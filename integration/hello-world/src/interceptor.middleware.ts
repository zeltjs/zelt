import type { Next } from '@zeltjs/core';
import {
  Middleware,
  MiddlewareWithOptions,
  middlewareOptions,
  response,
  withResponseHeaders,
} from '@zeltjs/core';

@Middleware
export class OverrideMiddleware {
  async use(_next: Next) {
    return Response.json('test');
  }
}

@Middleware
export class TransformMiddleware {
  async use(next: Next) {
    const original: unknown = await (await next()).response.json();
    return response().json({ data: original });
  }
}

@Middleware
export class StatusMiddleware extends MiddlewareWithOptions<{ statusCode: 200 | 400 | 500 }> {
  async use(next: Next, options = middlewareOptions(StatusMiddleware)) {
    const original: unknown = await (await next()).response.json();
    return response().status(options.statusCode).json({ data: original });
  }
}

@Middleware
export class HeaderMiddleware extends MiddlewareWithOptions<{
  headerName: string;
  headerValue: string;
}> {
  async use(next: Next, options = middlewareOptions(HeaderMiddleware)) {
    return withResponseHeaders(await next(), (headers) => {
      headers.set(options.headerName, options.headerValue);
    });
  }
}
