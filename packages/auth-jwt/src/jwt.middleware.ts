import type { Next, RequestAccessor } from '@zeltjs/core';
import { captureContext, inject, Middleware, request, response, setUser } from '@zeltjs/core';
import { JwtConfig } from './jwt.config';
import { messages } from './jwt.exceptions';
import { JwtService } from './jwt.service';

@Middleware
export class JwtMiddleware {
  constructor(
    private readonly jwtService = inject(JwtService),
    private readonly config = inject(JwtConfig),
  ) {}

  /** @throws {ZeltContextNotAvailableError | TypeError} */
  async use(next: Next, req = request()) {
    // Sync-context apps lose ambient access after await, so setUser runs in the entry context.
    const context = captureContext();
    const token = this.extractToken(req);

    if (!token) {
      return this.unauthorized('missing_token');
    }

    const verified = await this.jwtService.verify(token).then(
      (payload) => ({ ok: true as const, payload }),
      () => ({ ok: false as const }),
    );

    if (!verified.ok) {
      return this.unauthorized('invalid_token');
    }

    const { user, roles } = await this.config.resolveUser(verified.payload);
    context.run(() => setUser(user, roles));
    return next();
  }

  /** @throws {TypeError} */
  private unauthorized(reason: 'missing_token' | 'invalid_token') {
    return response()
      .status(401)
      .header('WWW-Authenticate', 'Bearer')
      .json({
        code: 'UNAUTHORIZED' as const,
        reason,
        message: messages[reason],
      });
  }
  private extractToken(req: RequestAccessor): string | null {
    if (this.config.driver === 'cookie') {
      return req.cookie(this.config.cookieName) ?? null;
    }

    const authHeader = req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return null;
    }
    return authHeader.slice(7);
  }
}
