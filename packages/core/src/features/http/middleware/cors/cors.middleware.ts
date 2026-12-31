import { cors } from 'hono/cors';

import { inject } from '../../../../kernel';
import { createHonoContext } from '../../hono-transport.feature';
import { getRequestContext } from '../../request';
import { Middleware } from '../middleware.decorator';
import type { MiddlewareInstance, Next } from '../middleware.types';
import { CorsConfig } from './cors.config';

@Middleware
export class CorsMiddleware implements MiddlewareInstance {
  private readonly delegate?: (next: Next) => Promise<Response>;

  constructor(config: CorsConfig = inject(CorsConfig)) {
    if (!this.isEnabled(config)) return;

    const handler = cors({
      origin: config.origin,
      allowMethods: config.allowMethods,
      allowHeaders: config.allowHeaders,
      exposeHeaders: config.exposeHeaders,
      ...(config.maxAge !== undefined && { maxAge: config.maxAge }),
      credentials: config.credentials,
    });
    this.delegate = async (next) => {
      const ctx = createHonoContext(getRequestContext().request);
      const preflight = await handler(ctx, async () => {
        ctx.res = await next();
      });
      return preflight ?? ctx.res;
    };
  }
  use(next: Next): Promise<Response> {
    return this.delegate ? this.delegate(next) : next();
  }
  private isEnabled(config: CorsConfig): boolean {
    const { origin } = config;
    return Array.isArray(origin) ? origin.length > 0 : origin !== '';
  }
}
