import { inject } from '@needle-di/core';
import { Env } from '../../../built-in-service';
import { ErrorHandler } from './error-handler.decorator';
import { internalError } from './internal-error.lib';

@ErrorHandler
export class StrictErrorHandler {
  constructor(private readonly env = inject(Env)) {}

  /** @throws {TypeError} */
  onError(err: Error) {
    return internalError(err, this.env);
  }
}
