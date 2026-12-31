import type { StandardSchemaV1 } from '@standard-schema/spec';
import { getCookie } from 'hono/cookie';
import { captureContext } from '../../../../kernel';
import type { ValidationIssue } from '../../error/error.types';
import { createHonoContext } from '../../hono-transport.feature';
import { UnsupportedMediaTypeException } from '../../http.exceptions';
import {
  AsyncValidationUnsupportedException,
  ValidationFailedException,
} from '../validated.exceptions';
import type { ValidationIssueOf } from '../validation-issue.types';
import { bodyRaw, getBody } from './body.lib';
import { pathParam } from './path-param.lib';
import { getRequestContext } from './request-context-store.lib';
import { resolveClientIp } from './resolve-client-ip.lib';

declare const __zeltRequestBodyBrand: unique symbol;
declare const __zeltRequestBodyType: unique symbol;
declare const __zeltRequestBodyInputType: unique symbol;
declare const __zeltRequestBodyIssueType: unique symbol;

type RequestAccessorBase<TBody> = {
  body(): Promise<TBody>;
  bodyRaw(): Promise<string>;
  pathParam(name: string): string;
  queryParam(name: string): string | undefined;
  queryParams(name: string): string[];
  header(name: string): string | undefined;
  cookie(name: string): string | undefined;
  ip(): string | undefined;
  url(): string;
  path(): string;
  method(): string;
};

export type RequestAccessor<TBody = unknown> = RequestAccessorBase<TBody>;

// TInput is what a client sends before the schema's transforms; TBody is what the handler receives after them.
// TIssue is the shape of each issue a client receives when validation fails.
export type RequestBodyAccessor<
  TBody,
  TInput = TBody,
  TIssue extends ValidationIssue = ValidationIssue,
  TTarget extends ValidationTarget = ValidationTarget,
> = RequestAccessor<TBody> & {
  readonly [__zeltRequestBodyBrand]: TTarget;
  readonly [__zeltRequestBodyType]: TBody;
  readonly [__zeltRequestBodyInputType]: TInput;
  readonly [__zeltRequestBodyIssueType]: TIssue;
};

export type ExtractRequestBody<H> =
  NonNullable<H> extends Record<typeof __zeltRequestBodyType, infer T> ? T : never;

export type ExtractRequestBodyInput<H> =
  NonNullable<H> extends Record<typeof __zeltRequestBodyInputType, infer T> ? T : never;

export type ExtractRequestBodyIssue<H> =
  NonNullable<H> extends Record<typeof __zeltRequestBodyIssueType, infer T extends ValidationIssue>
    ? T
    : never;

export type HasRequestBody<H> =
  NonNullable<H> extends Record<typeof __zeltRequestBodyBrand, ValidationTarget> ? true : false;

type ValidationTarget = 'json' | 'form';
type RequestOptions<Target extends ValidationTarget = ValidationTarget> = {
  readonly target?: Target;
};

const anySchema: StandardSchemaV1<unknown, unknown> = {
  '~standard': {
    version: 1,
    vendor: 'zelt',
    validate: (value) => ({ value }),
  },
};

const isThenable = (value: unknown): boolean => {
  if (value === null) return false;
  const valueType = typeof value;
  if (valueType !== 'object' && valueType !== 'function') return false;
  return typeof Reflect.get(Object(value), 'then') === 'function';
};

/** @throws {AsyncValidationUnsupportedException | ValidationFailedException} */
const validateBody = <Schema extends StandardSchemaV1>(
  raw: unknown,
  schema: Schema,
): StandardSchemaV1.InferOutput<Schema> => {
  const result = schema['~standard'].validate(raw);
  if (result instanceof Promise || isThenable(result)) {
    throw new AsyncValidationUnsupportedException({});
  }
  if (result.issues) {
    throw new ValidationFailedException({
      issues: result.issues,
      vendor: schema['~standard'].vendor,
    });
  }
  return result.value;
};

/** @throws {ZeltContextNotAvailableError | ZeltRouteConfigurationError | BadRequestException | UnsupportedMediaTypeException | AsyncValidationUnsupportedException | ValidationFailedException} */
export function request(): RequestAccessor<unknown>;
/** @throws {ZeltContextNotAvailableError | ZeltRouteConfigurationError | BadRequestException | UnsupportedMediaTypeException | AsyncValidationUnsupportedException | ValidationFailedException} */
export function request<Schema extends StandardSchemaV1>(
  schema: Schema,
  opts?: RequestOptions<'json'>,
): RequestBodyAccessor<
  StandardSchemaV1.InferOutput<Schema>,
  StandardSchemaV1.InferInput<Schema>,
  ValidationIssueOf<Schema>,
  'json'
>;
/** @throws {ZeltContextNotAvailableError | ZeltRouteConfigurationError | BadRequestException | UnsupportedMediaTypeException | AsyncValidationUnsupportedException | ValidationFailedException} */
export function request<Schema extends StandardSchemaV1>(
  schema: Schema,
  opts: { target: 'form' },
): RequestBodyAccessor<
  StandardSchemaV1.InferOutput<Schema>,
  StandardSchemaV1.InferInput<Schema>,
  ValidationIssueOf<Schema>,
  'form'
>;
/** @throws {ZeltContextNotAvailableError | ZeltRouteConfigurationError | BadRequestException | UnsupportedMediaTypeException | AsyncValidationUnsupportedException | ValidationFailedException} */
export function request<Schema extends StandardSchemaV1>(
  schema: Schema,
  opts?: RequestOptions,
): RequestBodyAccessor<
  StandardSchemaV1.InferOutput<Schema>,
  StandardSchemaV1.InferInput<Schema>,
  ValidationIssueOf<Schema>,
  ValidationTarget
>;
/** @throws {ZeltContextNotAvailableError | ZeltRouteConfigurationError | BadRequestException | UnsupportedMediaTypeException | AsyncValidationUnsupportedException | ValidationFailedException} */
export function request<Schema extends StandardSchemaV1>(
  schema?: Schema,
  opts?: RequestOptions,
): RequestAccessorBase<unknown> {
  const { request: raw } = getRequestContext();
  const ctx = createHonoContext(raw);
  const captured = captureContext();
  const bodySchema = schema ?? anySchema;
  const target: ValidationTarget = opts?.target ?? 'json';

  const accessor: RequestAccessorBase<unknown> = {
    async body() {
      const parsed = await captured.run(getBody);
      if (parsed.type === 'none')
        return bodySchema === anySchema
          ? undefined
          : captured.run(() => validateBody(undefined, bodySchema));
      if (parsed.type !== target)
        throw new UnsupportedMediaTypeException({ expected: target, actual: parsed.type });
      return bodySchema === anySchema
        ? parsed.val
        : captured.run(() => validateBody(parsed.val, bodySchema));
    },
    async bodyRaw() {
      return await captured.run(bodyRaw);
    },
    pathParam: (name: string) => captured.run(() => pathParam(name)),
    queryParam: (name: string) => ctx.req.query(name),
    queryParams: (name: string) => ctx.req.queries(name) ?? [],
    header: (name: string) => ctx.req.header(name),
    cookie: (name: string) => getCookie(ctx, name),
    ip: () => resolveClientIp(ctx),
    url: () => ctx.req.url,
    path: () => ctx.req.path,
    method: () => ctx.req.method,
  };
  return accessor;
}
