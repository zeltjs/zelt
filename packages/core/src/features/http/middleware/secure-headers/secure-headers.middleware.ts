import { secureHeaders } from 'hono/secure-headers';
import { inject } from '../../../../kernel';
import { createHonoContext } from '../../hono-transport.feature';
import { getRequestContext } from '../../request';
import type { HttpExecutionResult } from '../../response';
import { Middleware } from '../middleware.decorator';
import type { MiddlewareInstance, Next } from '../middleware.types';
import { SecureHeadersConfig } from './secure-headers.config';

@Middleware
export class SecureHeadersMiddleware implements MiddlewareInstance {
  private readonly apply: (request: Request, next: Next) => Promise<HttpExecutionResult>;
  constructor(config: SecureHeadersConfig = inject(SecureHeadersConfig)) {
    const handler = secureHeaders(config);
    this.apply = async (request, next) => {
      const ctx = createHonoContext(request);
      const result = await next();
      await handler(ctx, async () => {
        // Secure headers must be writable even for immutable fetch responses.
        ctx.res = new Response(result.response.body, result.response);
      });
      return { ...result, response: ctx.res };
    };
  }
  /** @throws {ZeltContextNotAvailableError} */
  use(next: Next, ctx = getRequestContext()): Promise<HttpExecutionResult> {
    return this.apply(ctx.request, next);
  }
}
