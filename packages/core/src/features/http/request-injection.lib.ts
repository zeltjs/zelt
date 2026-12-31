import type { RequestContext } from './middleware/middleware.types';
import { setRequestContext } from './request';
import { setBodySource, setPathParams } from './request/injection';

/** @throws {ZeltContextNotAvailableError} */
export const injectRequest = (ctx: RequestContext, params: Record<string, string>) => {
  setRequestContext(ctx);
  setBodySource({
    request: ctx.request,
    contentType: ctx.request.headers.get('content-type') ?? '',
  });
  setPathParams(params);
};
