import {
  createContextKey,
  getInternal,
  hasContext,
  setInternal,
  ZeltContextNotAvailableError,
} from '../../../../kernel';
import type { RequestContext } from '../../middleware/middleware.types';

const REQUEST_CONTEXT = /* @__PURE__ */ createContextKey<RequestContext>('zelt:http-request');

/** @throws {ZeltContextNotAvailableError} */
export const activeRequest = (): RequestContext | undefined =>
  hasContext() ? getInternal(REQUEST_CONTEXT) : undefined;

/** @throws {ZeltContextNotAvailableError} */
export const setRequestContext = (ctx: RequestContext): void => {
  setInternal(REQUEST_CONTEXT, ctx);
};

/** @throws {ZeltContextNotAvailableError} */
export const getRequestContext = (): RequestContext => {
  const ctx = getInternal(REQUEST_CONTEXT);
  if (!ctx)
    throw new ZeltContextNotAvailableError({
      primitive: 'requestContext',
      requiredContext: 'entry',
    });
  return ctx;
};
