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

export type ErrorBody = ValidationErrorBody | InternalErrorBody;
