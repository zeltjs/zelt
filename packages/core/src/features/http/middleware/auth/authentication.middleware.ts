import { Middleware } from '../middleware.decorator';
import type { Next } from '../middleware.types';
import { currentUser, unauthorized } from './auth.lib';

@Middleware
export class AuthenticationMiddleware {
  /** @throws {TypeError | ZeltContextNotAvailableError} */
  use(next: Next) {
    return currentUser() === undefined ? unauthorized() : next();
  }
}
