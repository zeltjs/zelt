import type {
  ExtractRequestBodyInput,
  ExtractRequestBodyIssue,
  HasRequestBody,
  HttpExecutionResult,
  HttpReply,
  HttpReplyFormat,
  HttpStatusCode,
  RequestErrorReply,
  routeResponseSources,
} from '@zeltjs/core';
import type { Hono } from 'hono';
import type { BlankEnv, Schema, TypedResponse } from 'hono/types';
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
type ValidatedParam<T> =
  T extends NonNullable<unknown> ? (HasRequestBody<T> extends true ? T : never) : never;
type BodyParam<H extends Callable> = ValidatedParam<Parameters<H>[number]>;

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

type Callable = (...args: never[]) => unknown;
type Source = readonly [name: string, method: Callable];
type Opaque<Origin extends string> = { readonly unknownSource: Origin };
type Reply<T, Origin extends string> = T extends ReplyData
  ? unknown extends T['body']
    ? Opaque<Origin>
    : HttpStatusCode extends T['status']
      ? Opaque<Origin>
      : ConvertReply<T>
  : T extends Response
    ? Opaque<Origin>
    : never;

type ControllerResponse<T> = unknown extends T
  ? Opaque<'controller'>
  : Reply<T, 'controller'> | WrapJson<Exclude<T, ReplyData | Response>>;

export type ExtractResponse<H extends Callable> = ControllerResponse<Awaited<ReturnType<H>>>;

export type ExtractValidationErrors<H extends Callable> = [BodyParam<H>] extends [never]
  ? never
  : ConvertReply<RequestErrorReply<ExtractRequestBodyIssue<BodyParam<H>>>>;

type FromSource<T, Origin extends string> = unknown extends T
  ? Opaque<Origin>
  : T extends HttpExecutionResult | undefined
    ? never
    : T extends ReplyData | Response
      ? Reply<T, Origin>
      : Opaque<Origin>;

type Groups = readonly (readonly Source[])[];
type MiddlewareSource = Source | readonly [string, Callable, Groups];
type MiddlewareResponses<S> = S extends MiddlewareSource
  ?
      | FromSource<Awaited<ReturnType<S[1]>>, `middleware:${S[0]}`>
      | (S extends readonly [string, Callable, infer Chain extends Groups]
          ? HandlerResponses<Chain, never>
          : never)
  : never;

type GroupResponses<
  Group extends readonly Source[],
  Outer extends Groups,
  H extends Callable,
> = Group extends readonly [infer First extends Source, ...infer Rest extends Source[]]
  ? [Awaited<ReturnType<First[1]>>] extends [never]
    ? HandlerResponses<Outer, H>
    :
        | FromSource<Awaited<ReturnType<First[1]>>, `errorHandler:${First[0]}`>
        | (undefined extends Awaited<ReturnType<First[1]>> ? GroupResponses<Rest, Outer, H> : never)
  : HandlerResponses<Outer, H>;

type Fallback<T> = T extends Opaque<string> ? T & { fallback: true } : T;

type HandlerResponses<Chain extends Groups, H extends Callable> = Chain extends readonly [
  infer First extends readonly Source[],
  ...infer Rest extends Groups,
]
  ? GroupResponses<First, Rest, H>
  :
      | Fallback<
          FromSource<
            ReturnType<
              InstanceType<ReturnType<typeof routeResponseSources>['fallback']>['onError']
            >,
            'errorHandler:DefaultErrorHandler'
          >
        >
      | ([H] extends [never] ? never : ExtractValidationErrors<H>);

export type Route<
  M extends string,
  P extends string,
  H extends Callable,
  Middlewares extends readonly MiddlewareSource[] = [],
  Handlers extends readonly Source[] | Groups = [],
> = {
  readonly method: M;
  readonly path: P;
  readonly params: ExtractPathParams<P>;
  readonly body: ExtractHandlerBody<H>;
  readonly response:
    | ExtractResponse<H>
    | MiddlewareResponses<Middlewares[number]>
    | HandlerResponses<
        Handlers extends Groups ? Handlers : [Extract<Handlers, readonly Source[]>],
        H
      >;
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

type ResponseToEndpointOutput<R> =
  R extends TypedResponse<infer T, infer S extends StatusCode, infer F extends string>
    ? { output: T; outputFormat: F; status: S }
    : { output: R; outputFormat: 'json'; status: 200 };

// Keep opaque branches beside the endpoints so a fallback cannot erase status narrowing in hc.
type OpaqueEndpoint = { output: unknown; outputFormat: 'body'; status: StatusCode; opaque: true };
type RouteResponseEndpoints<R, Known = Exclude<R, Opaque<string>>> = (
  | ResponseToEndpointOutput<Known>
  | ([Known] extends [never]
      ? OpaqueEndpoint
      : Exclude<Extract<R, Opaque<string>>, { fallback: true }> extends never
        ? never
        : OpaqueEndpoint)
) &
  ([Extract<R, Opaque<string>>] extends [never]
    ? unknown
    : { unknownSource: Extract<R, Opaque<string>>['unknownSource'] });

type Describe<E, P, M> = E extends { opaque: true; unknownSource: infer Origin }
  ? { path: P; method: M; unknownSource: Origin }
  : E extends { status: infer S; output: infer Body; outputFormat: infer F }
    ? { path: P; method: M; status: S; body: Body; format: F } & Pick<
        E,
        Extract<keyof E, 'unknownSource'>
      >
    : never;

type Responses<App> =
  App extends Hono<infer _Env, infer S, infer _Base>
    ? {
        [P in keyof S]: {
          [M in keyof S[P]]: Describe<
            S[P][M],
            P,
            M extends `$${infer Verb}` ? Uppercase<Verb> : never
          >;
        }[keyof S[P]];
      }[keyof S]
    : never;

type UnknownOf<R> = R extends { path: infer P; method: infer M; unknownSource: infer Origin }
  ? Origin extends string
    ? { path: P; method: M; source: Origin }
    : never
  : never;
export type UnknownResponses<App> = UnknownOf<Responses<App>>;

type ErrorOf<R> = R extends { status: infer S extends number }
  ? S extends number
    ? `${S}` extends `${4 | 5}${string}`
      ? Omit<R, 'status' | 'unknownSource'> & { status: S }
      : never
    : never
  : never;
export type ErrorResponses<App> = ErrorOf<Responses<App>>;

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
