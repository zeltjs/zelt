import type { StandardSchemaV1 } from '@standard-schema/spec';
import { response } from '../response';
import { defineRequestError } from './request-error.lib';
import { toValidationIssue } from './validation-issue.lib';

export type ValidationFailedContext = {
  issues: readonly StandardSchemaV1.Issue[];
  /** The Standard Schema vendor that reported the issues; selects which rule details reach clients. */
  vendor?: string;
};

export const ValidationFailedException = /* @__PURE__ */ defineRequestError(
  'ValidationFailedException',
  (ctx: ValidationFailedContext) => `Validation failed: ${ctx.issues.length} issue(s)`,
  (ctx) =>
    response()
      .status(400)
      .json({
        code: 'VALIDATION_FAILED' as const,
        issues: ctx.issues.map((issue) => toValidationIssue(issue, ctx.vendor)),
      }),
);

export const AsyncValidationUnsupportedException = /* @__PURE__ */ defineRequestError(
  'AsyncValidationUnsupportedException',
  (_ctx: unknown) => 'request() does not support async validation schemas.',
  (_, message) =>
    response()
      .status(500)
      .json({ code: 'ASYNC_VALIDATION_UNSUPPORTED' as const, message }),
);

export const BadRequestException = /* @__PURE__ */ defineRequestError(
  'BadRequestException',
  (ctx: { reason: string }) => ctx.reason,
  (_, message) =>
    response()
      .status(400)
      .json({ code: 'BAD_REQUEST' as const, message }),
);

export const UnsupportedMediaTypeException = /* @__PURE__ */ defineRequestError(
  'UnsupportedMediaTypeException',
  (ctx: { expected: string; actual: string }) => `Expected ${ctx.expected} body, got ${ctx.actual}`,
  (_, message) =>
    response()
      .status(415)
      .json({ code: 'UNSUPPORTED_MEDIA_TYPE' as const, message }),
);

const isRequestError = (error: Error) =>
  error instanceof BadRequestException ||
  error instanceof UnsupportedMediaTypeException ||
  error instanceof ValidationFailedException ||
  error instanceof AsyncValidationUnsupportedException;

export const requestErrorReply = (error: Error) => {
  if (isRequestError(error) && error.reply.status !== 500) return error.reply;
  return undefined;
};
