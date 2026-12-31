import { defineHttpException } from '../../kernel';
import type { BadRequestErrorBody, UnsupportedMediaTypeErrorBody } from './error/error.types';

export const BadRequestException = /* @__PURE__ */ defineHttpException(
  'BadRequestException',
  400,
  (ctx: { reason: string }) => ctx.reason,
  {
    buildResponse: (_ctx, status, message) =>
      Response.json({ code: 'BAD_REQUEST', message } satisfies BadRequestErrorBody, { status }),
  },
);

export const UnsupportedMediaTypeException = /* @__PURE__ */ defineHttpException(
  'UnsupportedMediaTypeException',
  415,
  (ctx: { expected: string; actual: string }) => `Expected ${ctx.expected} body, got ${ctx.actual}`,
  {
    buildResponse: (_ctx, status, message) =>
      Response.json(
        { code: 'UNSUPPORTED_MEDIA_TYPE', message } satisfies UnsupportedMediaTypeErrorBody,
        { status },
      ),
  },
);
