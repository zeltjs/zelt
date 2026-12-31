import { secureHeaders } from 'hono/secure-headers';
import { inject } from '../../../../kernel';
import { runHonoMiddleware } from '../../hono-transport.feature';
import { getRequestContext } from '../../request';
import { Middleware } from '../middleware.decorator';
import type { MiddlewareInstance, Next } from '../middleware.types';
import { SecureHeadersConfig } from './secure-headers.config';

@Middleware
export class SecureHeadersMiddleware implements MiddlewareInstance {
  private readonly apply: (request: Request, next: Next) => Promise<Response>;
  constructor(config: SecureHeadersConfig = inject(SecureHeadersConfig)) {
    const handler = secureHeaders(config);
    this.apply = (request, next) => runHonoMiddleware(handler, request, next);
  }
  /** @throws {ZeltContextNotAvailableError} */
  use(next: Next, ctx = getRequestContext()): Promise<Response> {
    return this.apply(ctx.request, next);
  }
}
