import type { Next } from '@zeltjs/core';
import { inject, LoggerService, Middleware, request } from '@zeltjs/core';

@Middleware
export class LoggingMiddleware {
  constructor(private readonly logger = inject(LoggerService)) {}

  async use(next: Next, req = request()): Promise<Response> {
    const start = performance.now();
    const res = await next();
    const duration = Math.round(performance.now() - start);

    this.logger.info('request', {
      method: req.method(),
      path: req.path(),
      status: res.status,
      duration,
    });

    return res;
  }
}
