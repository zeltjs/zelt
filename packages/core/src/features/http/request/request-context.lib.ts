import type { RequestContext } from '../middleware/middleware.types';

import { getRequestContext, prepareBodySourceForRawAccess } from './injection';

export { getRequestContext, setRequestContext } from './injection';

/** @throws {ZeltContextNotAvailableError | TypeError} */
export const requestContext = (): RequestContext => {
  const ctx = getRequestContext();
  prepareBodySourceForRawAccess();

  return ctx;
};
