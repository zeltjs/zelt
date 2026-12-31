import type { Next } from '@zeltjs/core';
import {
  inject,
  Middleware,
  MiddlewareWithOptions,
  middlewareOptions,
  UseMiddleware,
  withResponseHeaders,
} from '@zeltjs/core';

import { RateLimitConfig } from './rate-limit.config';
import { RateLimitExceededException, RateLimitUnavailableException } from './rate-limit.exceptions';
import { RateLimitService } from './rate-limit.service';
import type { RateLimitOptions } from './rate-limit.types';

@Middleware
export class RateLimitMiddleware extends MiddlewareWithOptions<RateLimitOptions> {
  constructor(
    private readonly limiter = inject(RateLimitService),
    private readonly config = inject(RateLimitConfig),
  ) {
    super();
  }

  /**
   * @throws {RateLimitExceededException} When rate limit is exceeded (429)
   * @throws {RateLimitUnavailableException} When rate limit service is unavailable (503)
   * @throws {ZeltContextNotAvailableError}
   * @throws {ZeltMiddlewareOptionsUnavailableError}
   * @throws {TypeError}
   */
  async use(next: Next, opts = middlewareOptions(RateLimitMiddleware)) {
    if (!this.config.enabled) {
      return next();
    }

    const key = typeof opts.key === 'string' ? opts.key : await opts.key();
    const r = await this.limiter.hit(key, {
      limit: opts.limit,
      windowSec: opts.windowSec,
    });

    if (!r.ok) {
      throw new RateLimitUnavailableException({});
    }

    const result = r.value;
    if (!result.allowed) {
      throw new RateLimitExceededException({
        limit: result.limit,
        remaining: result.remaining,
        retryAfterSec: result.retryAfterSec,
      });
    }

    const downstream = await next();
    // Retry-After and the quota must describe the same rejecting limiter.
    if (downstream.response.status === 429) return downstream;
    return withResponseHeaders(downstream, (headers) => {
      headers.set('X-RateLimit-Limit', String(result.limit));
      headers.set('X-RateLimit-Remaining', String(result.remaining));
    });
  }
}

/** @throws {E} */
export const RateLimit = (opts: RateLimitOptions): ReturnType<typeof UseMiddleware> =>
  UseMiddleware(RateLimitMiddleware.with(opts));
