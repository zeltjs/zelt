import { inject } from '@needle-di/core';
import { Env } from '../../../built-in-service';
import { HTTPException } from '../../../kernel';
import type { RequestContext } from '../middleware/middleware.types';
import type { HttpReply } from '../response';
import type { InternalErrorBody } from './error.types';
import { ErrorHandler } from './error-handler.decorator';
import { internalError } from './internal-error.lib';

@ErrorHandler
export class DefaultErrorHandler {
  constructor(private readonly env = inject(Env)) {}

  /** @throws {TypeError} */
  onError(err: Error, _c: RequestContext): HttpReply<InternalErrorBody, 500, 'json'> | Response {
    if (err instanceof HTTPException) return err.getResponse();
    return internalError(err, this.env);
  }
}
