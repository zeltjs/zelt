import { inject } from '@needle-di/core';
import { Env } from '../../../built-in-service';
import { HTTPException } from '../../../kernel';
import type { RequestContext } from '../middleware/middleware.types';
import type { HttpReply } from '../response';
import { response } from '../response';
import type { InternalErrorBody } from './error.types';
import { ErrorHandler } from './error-handler.decorator';

@ErrorHandler
export class DefaultErrorHandler {
  constructor(private readonly env = inject(Env)) {}

  /** @throws {TypeError} */
  onError(err: Error, _c: RequestContext): HttpReply<InternalErrorBody, 500, 'json'> | Response {
    if (err instanceof HTTPException) return err.getResponse();
    const isDev = this.env.getString('NODE_ENV', 'production') === 'development';
    const message = isDev ? err.message : 'internal server error';
    return response().status(500).json<InternalErrorBody>({ code: 'INTERNAL_ERROR', message });
  }
}
