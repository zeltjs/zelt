import { describe, expectTypeOf, it } from 'vitest';

import type {
  AsyncValidationUnsupportedException,
  BadRequestException,
  UnsupportedMediaTypeException,
  ValidationFailedException,
} from '../request/validated.exceptions';
import type { HttpReply } from '../response';
import type {
  BadRequestErrorBody,
  ErrorBody,
  InternalErrorBody,
  ValidationErrorBody,
  ValidationIssue,
} from './error.types';

describe('ValidationErrorBody', () => {
  it('type matches expected structure', () => {
    expectTypeOf<ValidationErrorBody>().toExtend<{
      code: 'VALIDATION_FAILED';
      readonly issues: readonly ValidationIssue[];
    }>();
  });

  it('issues carry the message and the key path to the invalid field', () => {
    expectTypeOf<ValidationIssue>().toEqualTypeOf<{
      readonly message: string;
      readonly path: readonly (string | number)[];
    }>();
  });
});

describe('ErrorBody', () => {
  it('can be ValidationErrorBody', () => {
    expectTypeOf<ValidationErrorBody>().toExtend<ErrorBody>();
  });

  it('can be InternalErrorBody', () => {
    expectTypeOf<InternalErrorBody>().toExtend<ErrorBody>();
  });
});

it('preserves the status and body of each request error', () => {
  type BadRequest = InstanceType<typeof BadRequestException>;
  expectTypeOf<BadRequest['status']>().toEqualTypeOf<400>();
  expectTypeOf<BadRequest['reply']>().toExtend<HttpReply<BadRequestErrorBody, 400>>();
  expectTypeOf<InstanceType<typeof ValidationFailedException>['status']>().toEqualTypeOf<400>();
  expectTypeOf<InstanceType<typeof UnsupportedMediaTypeException>['status']>().toEqualTypeOf<415>();
  expectTypeOf<
    InstanceType<typeof AsyncValidationUnsupportedException>['status']
  >().toEqualTypeOf<500>();
});
