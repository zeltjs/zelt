import { Container } from '@needle-di/core';
import { isWebResponse } from '@zeltjs/unsafe-type-lib';
import { LoggerService, WaitUntilAdaptor } from '../../built-in-service';
import {
  ContextRuntimeService,
  Injectable,
  inject,
  LifecycleManager,
  resolve,
  ZeltInternalError,
} from '../../kernel';
import { createHonoRouter } from './hono-transport.feature';
import type { HttpMountableRouter } from './http.types';
import { createBootstrapMiddleware } from './http-bootstrap.lib';
import { withErrorHandlers } from './http-error-handlers.lib';
import { CorsMiddleware } from './middleware/cors/cors.middleware';
import { SecureHeadersMiddleware } from './middleware/secure-headers/secure-headers.middleware';
import { renderHttpReply } from './response/response-rendering.feature';
import { fallbackErrorHandlers } from './route-responses.feature';
import type { ResolvedRoute } from './routing';
import { buildRoutes } from './routing';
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
  async createRouter(routes: readonly ResolvedRoute[]): Promise<HttpMountableRouter> {
    try {
      const hono = await createHonoRouter(routes);
      const resolver = {
        get: <T extends object>(cls: new (...args: never[]) => T): T =>
          resolve(this.container, cls),
      };
      const fallback = resolver.get(fallbackErrorHandlers[0]);
      hono.onError((error, c) => {
        const ctx = { request: c.req.raw };
        const result = fallback.onError(error, ctx);
        return isWebResponse(result) ? result : renderHttpReply(ctx, result);
      });
      const bootstrap = createBootstrapMiddleware(
        this.lifecycleManager,
        (error) => this.logger.error('After-response execution failed', { error }),
        (promise) => this.waitUntilAdaptor.waitUntil(promise),
        this.contextRuntime,
      );
      buildRoutes({
        hono,
        routes,
        resolver,
        lifecycle: this.lifecycleManager,
        bootstrap,
        defaults: [CorsMiddleware, SecureHeadersMiddleware],
        fallback: (handler) => withErrorHandlers(fallbackErrorHandlers, resolver, handler),
      });
      return hono;
    } catch (cause) {
      throw new ZeltInternalError({ reason: 'http_router_init_failed' }, cause);
    }
  }
}
