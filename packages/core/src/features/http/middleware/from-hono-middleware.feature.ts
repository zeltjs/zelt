import type { MiddlewareHandler } from 'hono';
import { runHonoMiddleware } from '../hono-transport.feature';
import { requestContext } from '../request';
import { Middleware } from './middleware.decorator';
import type { MiddlewareClass, Next } from './middleware.types';

export const fromHonoMiddleware = (handler: MiddlewareHandler): MiddlewareClass => {
  class HonoMiddlewareAdaptor {
    /** @throws {ZeltContextNotAvailableError | TypeError} */
    use(next: Next) {
      return runHonoMiddleware(handler, requestContext().request, next);
    }
  }
  Middleware(HonoMiddlewareAdaptor);
  return HonoMiddlewareAdaptor;
};
