import { Container } from '@needle-di/core';
import type { Hono } from 'hono';
import { LoggerService, WaitUntilAdaptor } from '../../built-in-service';
import type { ResolverHandle } from '../../kernel';
import {
  ContextRuntimeService,
  Injectable,
  inject,
  LifecycleManager,
  resolve,
  ZeltInternalError,
} from '../../kernel';
import { DefaultErrorHandler } from './error/default.error-handler';
import type { HttpOptions } from './http.types';
import { createBootstrapMiddleware, createRequestRootChecker } from './http-bootstrap.lib';
import type { LocalRouter } from './http-children.lib';
import { moduleRouter } from './http-children.lib';
import { createRouterErrorHandler, resolveErrorHandlers } from './http-error-handlers.lib';
import {
  guardMiddleware,
  middlewareIdentity,
  oncePerRequest,
  resolveIsolatedMiddleware,
  resolveNativeMiddleware,
} from './middleware';
import { CorsMiddleware } from './middleware/cors/cors.middleware';
import type {
  HonoMiddleware,
  NativeMiddlewareClass,
  RequestContext,
} from './middleware/middleware.types';
import { SecureHeadersMiddleware } from './middleware/secure-headers/secure-headers.middleware';
import { createRequestInjectionMiddleware } from './request-injection.lib';
import { buildRoutes } from './routing';

export type { HttpChildOptions, HttpMetadata, HttpModuleOptions, HttpOptions } from './http.types';

type RouteHandler = (c: RequestContext) => Promise<Response>;

type HonoInstance = Hono;

type HonoConstructor = typeof import('hono').Hono;

type _HonoConstructorCheck = HonoConstructor extends new (options: {
  readonly strict: boolean;
}) => HonoInstance
  ? true
  : never;

type _HonoInstanceCheck = HonoInstance extends {
  readonly get: (path: string, handler: RouteHandler) => unknown;
  readonly post: (path: string, handler: RouteHandler) => unknown;
  readonly put: (path: string, handler: RouteHandler) => unknown;
  readonly patch: (path: string, handler: RouteHandler) => unknown;
  readonly delete: (path: string, handler: RouteHandler) => unknown;
  readonly use: (handler: HonoMiddleware) => unknown;
  readonly onError: (handler: (err: Error, c: RequestContext) => Promise<Response>) => unknown;
  readonly route: (path: string, app: Hono) => unknown;
  readonly fetch: (request: Request) => Response | Promise<Response>;
}
  ? true
  : never;

@Injectable()
export class HttpService {
  constructor(
    private readonly container: Container = inject(Container),
    private readonly lifecycleManager: LifecycleManager = inject(LifecycleManager),
    private readonly logger: LoggerService = inject(LoggerService),
    private readonly waitUntilAdaptor: WaitUntilAdaptor = inject(WaitUntilAdaptor),
    private readonly contextRuntime: ContextRuntimeService = inject(ContextRuntimeService),
  ) {}

  /** @throws {ZeltInternalError} */
  async createLocalRouter(options: HttpOptions): Promise<LocalRouter> {
    try {
      return await this.initializeHono(options);
    } catch (cause) {
      throw new ZeltInternalError({ reason: 'http_router_init_failed' }, cause);
    }
  }

  /** @throws {unknown} */
  private async initializeHono(options: HttpOptions): Promise<LocalRouter> {
    const Hono = await this.loadHonoConstructor();
    const fallbackHandler = resolve(this.container, DefaultErrorHandler);
    const resolver = {
      get: <T extends object>(cls: new (...args: never[]) => T): T => resolve(this.container, cls),
    };

    const routerToken = Symbol('zelt:http-router');
    const hono = new Hono({ strict: false });
    const bootstrap = createBootstrapMiddleware(
      this.lifecycleManager,
      routerToken,
      (error) => {
        // Sink for both after-response callback rejections and waitUntil
        // registration failures — keep the message generic enough for both.
        this.logger.error('After-response execution failed', { error });
      },
      (promise) => this.waitUntilAdaptor.waitUntil(promise),
      this.contextRuntime,
    );
    const errorHandlers = resolveErrorHandlers(options.errorHandlers ?? [], this.container);
    const routerErrorHandler = createRouterErrorHandler(
      errorHandlers,
      fallbackHandler,
      createRequestRootChecker(routerToken),
    );
    hono.onError(routerErrorHandler);

    const defaults = [
      bootstrap,
      createRequestInjectionMiddleware(),
      ...this.securityMiddlewares(resolver),
    ];
    // A notFound handler stays local to the receiving router when mounted.
    // Preflight and 404 still need request defaults, never module middleware.
    const unmatched = new Hono({ strict: false });
    unmatched.onError(routerErrorHandler);
    for (const middleware of defaults) unmatched.use(middleware);
    hono.notFound((c) => unmatched.fetch(c.req.raw));

    const middlewares = [
      ...defaults,
      ...(options.middlewares ?? []).map((input) => {
        const middleware = resolveIsolatedMiddleware(input, resolver);
        return guardMiddleware(middlewareIdentity(input), oncePerRequest(middleware, middleware));
      }),
    ];
    const local = hono.basePath(options.path ?? '/');
    buildRoutes({
      hono: local,
      controllers: options.controllers ?? [],
      middlewares,
      resolver,
      lifecycle: this.lifecycleManager,
    });

    return moduleRouter(local, middlewares);
  }

  /** @throws {ZeltContextNotAvailableError | TypeError} */
  private securityMiddlewares(resolver: ResolverHandle): HonoMiddleware[] {
    const defaults: readonly NativeMiddlewareClass[] = [CorsMiddleware, SecureHeadersMiddleware];
    return defaults.map((input) => {
      const identity = middlewareIdentity(input);
      return guardMiddleware(
        identity,
        oncePerRequest(identity, resolveNativeMiddleware(input, resolver)),
      );
    });
  }

  private async loadHonoConstructor(): Promise<HonoConstructor> {
    const honoModule = await import('hono');
    return honoModule.Hono;
  }
}
