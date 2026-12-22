import type { ErrorBody, InternalErrorBody, ValidationErrorBody } from '@zeltjs/core';
import { Controller, Get, Post, request, response } from '@zeltjs/core';

declare const BrandSymbol: unique symbol;
declare const FlavorSymbol: unique symbol;

interface ExternalBrand<TName extends string> {
  readonly [BrandSymbol]: { readonly [TKey in TName]: TKey };
}

interface ExternalFlavor<TName extends string> {
  readonly [FlavorSymbol]?: { readonly [TKey in TName]: TKey };
}

type BrandedUserId = string & ExternalBrand<'UserId'>;
type FlavoredCount = number & ExternalFlavor<'Count'>;

enum Role {
  Admin = 'admin',
  Member = 'member',
}

type CreateOrderInput = {
  userId: BrandedUserId;
  count?: FlavoredCount;
  role: Role;
  tags: readonly [string, number?];
  meta: Record<string, string>;
};

const createOrderSchema = {
  '~standard': {
    version: 1,
    vendor: 'valibot-like-test',
    validate: (value: unknown) => ({ value: value as CreateOrderInput }),
    types: undefined as unknown as { input: CreateOrderInput; output: CreateOrderInput },
  },
} as const;

const reportErrorSchema = {
  '~standard': {
    version: 1,
    vendor: 'core-error-test',
    validate: (value: unknown) => ({ value: value as InternalErrorBody }),
    types: undefined as unknown as { input: InternalErrorBody; output: InternalErrorBody },
  },
} as const;

@Controller('/portable-external')
export class PortableExternalTypesController {
  /** @throws {TypeError} */
  @Post('/orders')
  create(req = request(createOrderSchema), res = response()) {
    void req;
    const id = 'ord-1' as BrandedUserId;
    if (!id) {
      const errorBody: InternalErrorBody = { code: 'INTERNAL_ERROR', message: 'failed' };
      return res.status(500).json(errorBody);
    }
    return res.status(201).json({ id, role: Role.Admin, count: 1 as FlavoredCount });
  }

  @Post('/report')
  report(req = request(reportErrorSchema)) {
    void req;
    return { received: true };
  }

  @Get('/errors')
  errorSample(): ErrorBody {
    const body: ValidationErrorBody = { code: 'VALIDATION_FAILED', issues: [] };
    return body;
  }
}
