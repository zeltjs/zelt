import { secureHeaders } from 'hono/secure-headers';
import { inject } from '../../../../kernel';
import { createHonoContext } from '../../hono-transport.feature';
import { getRequestContext } from '../../request';
import { Middleware } from '../middleware.decorator';
import type { MiddlewareInstance, Next } from '../middleware.types';
import { SecureHeadersConfig } from './secure-headers.config';

@Middleware
export class SecureHeadersMiddleware implements MiddlewareInstance {
  private readonly apply: (request: Request, next: Next) => Promise<Response>;
  constructor(config: SecureHeadersConfig = inject(SecureHeadersConfig)) {
    const handler = secureHeaders(config);
    this.apply = async (request, next) => {
      const ctx = createHonoContext(request);
      await handler(ctx, async () => {
        const result = await next();
        // Secure headers must be writable even for immutable fetch responses.
        ctx.res = new Response(result.body, result);
      });
      return ctx.res;
    };
  }
  /** @throws {ZeltContextNotAvailableError} */
  use(next: Next, ctx = getRequestContext()): Promise<Response> {
    return this.apply(ctx.request, next);
  }
}
