import type { LifecycleManager } from '../../kernel';
import { ContextRuntimeService } from '../../kernel';
import type { Next } from './middleware/middleware.types';
import { activeRequest } from './request';
import {
  flushAfterResponseCallbacks,
  initializeAfterResponseCallbacks,
} from './request/after-response.feature';

export const createBootstrapMiddleware = (
  lifecycle: LifecycleManager,
  onAfterResponseError?: (error: unknown) => void,
  waitUntil?: (promise: Promise<void>) => void,
  contextRuntime: ContextRuntimeService = new ContextRuntimeService(),
) => {
  return async (next: Next): Promise<Response> => {
    const scope = contextRuntime.createScope(activeRequest() === undefined);
    await lifecycle.startupPending();

    /** @throws {ZeltContextNotAvailableError} */
    async function run(): Promise<Response> {
      initializeAfterResponseCallbacks();
      try {
        return await next();
      } finally {
        scope.run(() => {
          const flushed = flushAfterResponseCallbacks(onAfterResponseError);
          try {
            waitUntil?.(flushed);
          } catch (error) {
            onAfterResponseError?.(error);
          }
        });
      }
    }

    return scope.run(run);
  };
};
