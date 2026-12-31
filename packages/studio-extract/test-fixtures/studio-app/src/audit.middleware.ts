import type { Next } from '@zeltjs/core';
import { Middleware } from '@zeltjs/core';

@Middleware
export class AuditMiddleware {
  async use(next: Next) {
    return next();
  }
}
