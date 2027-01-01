import type { HttpReply } from '../response/http-reply.types';

export type ValidationIssue = {
  readonly message: string;
  readonly path: readonly (string | number)[];
};

export type ValidationErrorBody<TIssue extends ValidationIssue = ValidationIssue> = {
  code: 'VALIDATION_FAILED';
  readonly issues: readonly TIssue[];
};

export type InternalErrorBody = {
  code: 'INTERNAL_ERROR';
  readonly message: string;
};

export type BadRequestErrorBody = { code: 'BAD_REQUEST'; readonly message: string };
export type UnsupportedMediaTypeErrorBody = {
  code: 'UNSUPPORTED_MEDIA_TYPE';
  readonly message: string;
};
export type UnauthorizedErrorBody = { code: 'UNAUTHORIZED'; readonly message: string };
export type ForbiddenErrorBody = { code: 'FORBIDDEN'; readonly message: string };

export type RequestErrorReply<Issue extends ValidationIssue = ValidationIssue> =
  | HttpReply<ValidationErrorBody<Issue>, 400>
  | HttpReply<BadRequestErrorBody, 400>
  | HttpReply<UnsupportedMediaTypeErrorBody, 415>;

export type ErrorBody =
  | RequestErrorReply['body']
  | InternalErrorBody
  | UnauthorizedErrorBody
  | ForbiddenErrorBody;
