import { defineHttpException } from '@zeltjs/core';

type LimitContext = { limit: number; remaining: number; retryAfterSec: number };

export const exceededBody = ({ retryAfterSec }: LimitContext) => ({
  code: 'RATE_LIMIT_EXCEEDED' as const,
  message: `Rate limit exceeded. Retry after ${retryAfterSec}s`,
  retryAfterSec,
});
export const exceededHeaders = (ctx: LimitContext) => ({
  'X-RateLimit-Limit': String(ctx.limit),
  'X-RateLimit-Remaining': '0',
  'Retry-After': String(ctx.retryAfterSec),
});
export const unavailableBody = () => ({
  code: 'RATE_LIMIT_UNAVAILABLE' as const,
  message: 'Rate limit service unavailable',
});

export const RateLimitExceededException = defineHttpException(
  'RateLimitExceededException',
  429,
  (ctx: LimitContext) => exceededBody(ctx).message,
  {
    buildResponse: (ctx, status) =>
      Response.json(exceededBody(ctx), { status, headers: exceededHeaders(ctx) }),
  },
);

export const RateLimitUnavailableException = defineHttpException(
  'RateLimitUnavailableException',
  503,
  () => unavailableBody().message,
  { buildResponse: (_ctx, status) => Response.json(unavailableBody(), { status }) },
);
