import type { ForbiddenErrorBody } from '../../error/error.types';
import { middlewareOptions } from '../../request/injection';
import { response } from '../../response';
import { MiddlewareWithOptions } from '..';
import { Middleware } from '../middleware.decorator';
import type { Next } from '../middleware.types';
import { currentRoles, currentUser, unauthorized } from './auth.lib';

@Middleware
export class RoleMiddleware extends MiddlewareWithOptions<readonly string[]> {
  /** @throws {TypeError | ZeltContextNotAvailableError | ZeltMiddlewareOptionsUnavailableError} */
  use(next: Next, required = middlewareOptions(RoleMiddleware)) {
    if (currentUser() === undefined) return unauthorized();
    const roles = currentRoles();
    if (required.some((role) => roles.includes(role))) return next();
    return response().status(403).json<ForbiddenErrorBody>({
      code: 'FORBIDDEN',
      message: 'Insufficient permissions',
    });
  }
}
