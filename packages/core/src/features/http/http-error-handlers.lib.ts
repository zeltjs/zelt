import type { ResolverHandle } from '../../kernel';
import { captureContext, ZeltInternalError } from '../../kernel';
import { StrictErrorHandler } from './error/strict.error-handler';
import type { Handler } from './middleware';
import type { ErrorHandlerClass } from './middleware/middleware.types';
import { requestErrorReply } from './request/validated.exceptions';
import { renderReplyResult } from './response/response-rendering.feature';

export const withErrorHandlers = (
  classes: readonly ErrorHandlerClass[],
  resolver: ResolverHandle,
  handler: Handler,
): Handler => {
  if (!classes.length) return handler;
  const handlers = classes.map((cls) => resolver.get(cls));
  return async (ctx) => {
    const scope = captureContext();
    try {
      return await handler(ctx);
    } catch (cause) {
      const error =
        cause instanceof Error
          ? cause
          : new ZeltInternalError({ reason: 'http_non_error_thrown' }, cause);
      for (const instance of handlers) {
        const reply = instance instanceof StrictErrorHandler ? requestErrorReply(error) : undefined;
        const result = reply ?? (await scope.run(() => instance.onError(error, ctx)));
        const rendered = renderReplyResult(ctx, result);
        if (rendered) return { kind: 'thrown', response: rendered, error: cause };
      }
      throw cause;
    }
  };
};
