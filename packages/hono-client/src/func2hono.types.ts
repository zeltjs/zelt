import type {
  ExtractRequestBodyInput,
  ExtractRequestBodyIssue,
  HasRequestBody,
  HttpReply,
  HttpReplyFormat,
  HttpStatusCode,
  InternalErrorBody,
  ValidationErrorBody,
} from '@zeltjs/core';
import type { Hono } from 'hono';
import type { BlankEnv, ExtractSchema, Schema, TypedResponse } from 'hono/types';
import type { StatusCode } from 'hono/utils/http-status';
import type { JSONParsed } from 'hono/utils/types';

// === Extract types ===

export type ExtractPathParams<P extends string> = string extends P
  ? Record<string, string>
  : P extends `${infer _Head}:${infer Param}/${infer Rest}`
    ? { [K in Param | keyof ExtractPathParams<`/${Rest}`>]: string }
    : P extends `${infer _Head}:${infer Param}`
      ? { [K in Param]: string }
      : Record<string, never>;

// The parameter that requests a validated body; never when the handler reads no body.
type BodyParam<H extends (...args: never[]) => unknown> = H extends (
  a0: infer A0,
  ...r0: infer _R0
) => unknown
  ? HasRequestBody<A0> extends true
    ? A0
    : H extends (b0: infer _B0, a1: infer A1, ...r1: infer _R1) => unknown
      ? HasRequestBody<A1> extends true
        ? A1
        : H extends (c0: infer _C0, c1: infer _C1, a2: infer A2, ...r2: infer _R2) => unknown
          ? HasRequestBody<A2> extends true
            ? A2
            : never
          : never
      : never
  : never;

export type ExtractHandlerBody<H extends (...args: never[]) => unknown> = [BodyParam<H>] extends [
  never,
]
  ? never
  : ExtractRequestBodyInput<BodyParam<H>>;

type ReplyData = HttpReply<unknown, HttpStatusCode, HttpReplyFormat>;

type ConvertReply<T> =
  T extends HttpReply<infer Body, infer Status, infer Format>
    ? Format extends 'json'
      ? TypedResponse<JSONParsed<Body>, Status, 'json'>
      : Format extends 'redirect'
        ? TypedResponse<undefined, Status, 'redirect'>
        : Format extends 'empty'
          ? TypedResponse<undefined, Status, 'body'>
          : Format extends 'stream' | 'streamText' | 'sse'
            ? TypedResponse<unknown, Status, 'body'>
            : TypedResponse<Body, Status, Format>
    : never;

type WrapJson<T> = [T] extends [never] ? never : TypedResponse<JSONParsed<T>, 200, 'json'>;

export type UnknownResponse<Source = unknown, Status extends StatusCode = StatusCode> = {
  readonly status: Status;
  kind: 'unknown';
  readonly source: Source;
};

type Handler = (...args: never[]) => unknown;

type ReplyContract<T, Source> = unknown extends T
  ? UnknownResponse<Source>
  : T extends Response
    ? UnknownResponse<Source>
    : T extends HttpReply<infer Body, infer Status, 'json'>
      ? unknown extends Body
        ? UnknownResponse<Source, Status>
        : ConvertReply<T>
      : ConvertReply<T>;

type ControllerResponse<T, Source> =
  | ReplyContract<T, Source>
  | (unknown extends T ? never : WrapJson<Exclude<T, ReplyData | Response>>);

export type ExtractResponse<H extends Handler> = ControllerResponse<Awaited<ReturnType<H>>, H>;

export type HandlerResponse<Source, H extends Handler = () => unknown> = ReplyContract<
  Awaited<ReturnType<H>>,
  Source
>;

type ErrorResponse<Status extends StatusCode, Code extends string> = TypedResponse<
  { code: Code; message: string },
  Status,
  'json'
>;

type RequestErrors<H extends Handler> = [BodyParam<H>] extends [never]
  ? never
  :
      | ExtractValidationErrors<H>
      | ErrorResponse<400, 'BAD_REQUEST'>
      | ErrorResponse<415, 'UNSUPPORTED_MEDIA_TYPE'>;

type AuthorizationErrors<Auth> = Auth extends 'roles' | 'authenticated'
  ?
      | ErrorResponse<401, 'UNAUTHORIZED'>
      | (Auth extends 'roles' ? ErrorResponse<403, 'FORBIDDEN'> : never)
  : never;

export type ExtractValidationErrors<H extends (...args: never[]) => unknown> = [
  BodyParam<H>,
] extends [never]
  ? never
  : TypedResponse<
      JSONParsed<ValidationErrorBody<ExtractRequestBodyIssue<BodyParam<H>>>>,
      400,
      'json'
    >;

// === Route type ===

export type Route<
  M extends string,
  P extends string,
  H extends Handler,
  Extra = never,
  Auth extends 'roles' | 'authenticated' = never,
> = {
  readonly method: M;
  readonly path: P;
  readonly params: ExtractPathParams<P>;
  readonly body: ExtractHandlerBody<H>;
  readonly response:
    | ControllerResponse<Awaited<ReturnType<H>>, `${M} ${P}`>
    | RequestErrors<H>
    | Extra
    | AuthorizationErrors<Auth>
    | TypedResponse<JSONParsed<InternalErrorBody>, 500, 'json'>;
};

// === BuildAppType ===

type MethodKey<M extends string> = M extends 'GET'
  ? '$get'
  : M extends 'POST'
    ? '$post'
    : M extends 'PUT'
      ? '$put'
      : M extends 'PATCH'
        ? '$patch'
        : M extends 'DELETE'
          ? '$delete'
          : never;

type ResponseToEndpointOutput<R> = R extends UnknownResponse
  ? { output: unknown; outputFormat: 'body'; status: R['status']; unknownResponse: R }
  : R extends TypedResponse<infer T, infer S extends StatusCode, infer F extends string>
    ? { output: T; outputFormat: F; status: S }
    : { output: R; outputFormat: 'json'; status: 200 };

type RouteResponseEndpoints<R> = R extends unknown ? ResponseToEndpointOutput<R> : never;

type IsEmptyRecord<P> = P extends Record<string, never> ? true : false;
type ParamInput<P> = IsEmptyRecord<P> extends true ? Record<never, never> : { param: P };
type BodyInput<B> = [B] extends [never] ? Record<never, never> : { json: B };
type RouteInput<P, B> = ParamInput<P> & BodyInput<B>;

type RouteMethodEntry<
  R extends { method: string; params: unknown; body: unknown; response: unknown },
> = {
  [K in MethodKey<R['method'] & string>]: {
    input: RouteInput<R['params'], R['body']>;
  } & RouteResponseEndpoints<R['response']>;
};

type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (
  x: infer I,
) => void
  ? I
  : never;

type RouteToSchema<R> = R extends {
  method: string;
  path: infer P extends string;
  params: unknown;
  body: unknown;
  response: unknown;
}
  ? { [K in P]: RouteMethodEntry<R & { method: string }> }
  : never;

type BuildSchema<Routes extends readonly unknown[]> = UnionToIntersection<
  RouteToSchema<Routes[number]>
>;

export type BuildAppType<
  Routes extends readonly { readonly method: string; readonly path: string }[],
> = Hono<BlankEnv, BuildSchema<Routes> extends Schema ? BuildSchema<Routes> : never, '/'>;

type UnknownEndpoint<Path, Method, Endpoint> = Endpoint extends {
  unknownResponse: infer Marker extends UnknownResponse;
}
  ? { readonly path: Path; readonly method: Method; readonly source: Marker['source'] }
  : never;

type UnknownEndpoints<S> = {
  [P in keyof S]: { [M in keyof S[P]]: UnknownEndpoint<P, M, S[P][M]> }[keyof S[P]];
}[keyof S];

export type UnknownResponses<App> = UnknownEndpoints<ExtractSchema<App>>;
