import type { Env } from '../../../built-in-service';
import { response } from '../response';
import type { InternalErrorBody } from './error.types';

/** @throws {TypeError} */
export const internalError = (err: Error, env: Env) => {
  const isDev = env.getString('NODE_ENV', 'production') === 'development';
  const message = isDev ? err.message : 'internal server error';
  return response().status(500).json<InternalErrorBody>({ code: 'INTERNAL_ERROR', message });
};
