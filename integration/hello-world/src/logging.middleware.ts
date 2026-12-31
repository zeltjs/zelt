import type { Next } from '@zeltjs/core';
import { Middleware, withResponseHeaders } from '@zeltjs/core';

@Middleware
export class LoggingMiddleware {
  async use(next: Next) {
    return withResponseHeaders(await next(), (headers) => {
      headers.set('X-Middleware-Executed', 'true');
    });
  }
}
