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
import type { HttpMountableRouter, HttpOptions } from './http.types';
import { createBootstrapMiddleware, createRequestRootChecker } from './http-bootstrap.lib';
import { createRouterErrorHandler, resolveErrorHandlers } from './http-error-handlers.lib';
import type { HttpRouter } from './http-mount.lib';
import { createMount, fallbackOnly, mountChild, registerEntry } from './http-mount.lib';
import type { SkippedMiddlewareSets } from './middleware';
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
  MiddlewareInput,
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
  async createLocalRouter(
    options: HttpOptions,
    children: readonly HttpMountableRouter[] = [],
    path = '/',
  ): Promise<HttpRouter> {
    try {
      return await this.initializeHono(options, children, path);
    } catch (cause) {
      throw new ZeltInternalError({ reason: 'http_router_init_failed' }, cause);
    }
  }

  /** @throws {unknown} */
  private async initializeHono(
    options: HttpOptions,
    children: readonly HttpMountableRouter[],
    path: string,
  ): Promise<HttpRouter> {
    const Hono = await this.loadHonoConstructor();
    const fallbackHandler = resolve(this.container, DefaultErrorHandler);
    const resolver = {
      get: <T extends object>(cls: new (...args: never[]) => T): T => resolve(this.container, cls),
    };

    const routerToken = Symbol('zelt:http-router');
    const hono = createMount(new Hono({ strict: false }));
    hono.use(
      createBootstrapMiddleware(
        this.lifecycleManager,
        routerToken,
        (error) => {
          // Sink for both after-response callback rejections and waitUntil
          // registration failures — keep the message generic enough for both.
          this.logger.error('After-response execution failed', { error });
        },
        (promise) => this.waitUntilAdaptor.waitUntil(promise),
        this.contextRuntime,
      ),
    );
    // Request helpers (body() etc.) must work inside the security and user
    // middlewares below, so injection happens before they run.
    hono.use(createRequestInjectionMiddleware());

    const errorHandlers = resolveErrorHandlers(options.errorHandlers ?? [], this.container);
    const routerErrorHandler = createRouterErrorHandler(
      errorHandlers,
      fallbackHandler,
      createRequestRootChecker(routerToken),
    );
    hono.onError(routerErrorHandler);

    const scope = this.createMiddlewareScope(options.middlewares ?? [], resolver);
    for (const middleware of scope(undefined)) hono.use(fallbackOnly(middleware));
    buildRoutes({
      hono,
      controllers: options.controllers ?? [],
      resolver,
      lifecycle: this.lifecycleManager,
      enter: (skipped) => {
        registerEntry(hono, skipped);
        return scope(skipped);
      },
    });
    for (const child of children) mountChild(hono, child, path, new Hono({ strict: false }), scope);
    return hono;
  }

  /** @throws {ZeltContextNotAvailableError | TypeError} */
  private createMiddlewareScope(inputs: readonly MiddlewareInput[], resolver: ResolverHandle) {
    const security: readonly NativeMiddlewareClass[] = [CorsMiddleware, SecureHeadersMiddleware];
    const layers = [
      ...security.map((input) => ({
        identity: middlewareIdentity(input),
        execute: oncePerRequest(input, resolveNativeMiddleware(input, resolver)),
      })),
      ...inputs.map((input) => ({
        identity: middlewareIdentity(input),
        execute: oncePerRequest(Symbol(), resolveIsolatedMiddleware(input, resolver)),
      })),
    ];
    return (skipped: SkippedMiddlewareSets | undefined) =>
      layers.map(({ identity, execute }) => guardMiddleware(identity, execute, { skipped }));
  }

  private async loadHonoConstructor(): Promise<HonoConstructor> {
    const honoModule = await import('hono');
    return honoModule.Hono;
  }
}
