import type { StandardSchemaV1 } from '@standard-schema/spec';
import type { HttpExceptionClass } from '../../../kernel';
import { defineHttpException } from '../../../kernel';
import type { ValidationErrorBody } from '../error/error.types';
import { toValidationIssue } from './validation-issue.lib';

export type ValidationFailedContext = {
  issues: readonly StandardSchemaV1.Issue[];
  /** The Standard Schema vendor that reported the issues; selects which rule details reach clients. */
  vendor?: string;
};

export const ValidationFailedException: HttpExceptionClass<ValidationFailedContext> =
  /* @__PURE__ */ defineHttpException(
    'ValidationFailedException',
    400,
    (ctx: ValidationFailedContext) => `Validation failed: ${ctx.issues.length} issue(s)`,
    {
      buildResponse: (ctx, status) =>
        Response.json(
          {
            code: 'VALIDATION_FAILED',
            issues: ctx.issues.map((issue) => toValidationIssue(issue, ctx.vendor)),
          } satisfies ValidationErrorBody,
          { status },
        ),
    },
  );

const ASYNC_VALIDATION_MESSAGE = 'request() does not support async validation schemas.';

export const AsyncValidationUnsupportedException: HttpExceptionClass<unknown> =
  /* @__PURE__ */ defineHttpException(
    'AsyncValidationUnsupportedException',
    500,
    () => ASYNC_VALIDATION_MESSAGE,
    {
      buildResponse: (_ctx, status, message) =>
        Response.json({ code: 'ASYNC_VALIDATION_UNSUPPORTED', message }, { status }),
    },
  );
