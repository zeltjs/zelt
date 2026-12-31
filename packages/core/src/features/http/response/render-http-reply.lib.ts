import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { stream, streamSSE, streamText } from 'hono/streaming';
import { match } from 'ts-pattern';
import { createHonoContext } from '../hono-transport.feature';
import type { MiddlewareOutput, RequestContext } from '../middleware/middleware.types';
import { getHttpReply } from './http-reply.lib';
import type {
  AnyHttpReply,
  HttpExecutionResult,
  ResponseHeaderOperation,
} from './http-reply.types';
import { ResponseBuilder } from './response.lib';

/** @throws {TypeError} */
const renderBody = (ctx: Context, reply: Extract<AnyHttpReply, { format: 'body' }>): Response => {
  // Hono's body overloads cover fewer BodyInit variants than its runtime accepts.
  const result: unknown = Reflect.apply(ctx.body, ctx, [reply.body, reply.status]);
  if (!(result instanceof Response))
    throw new TypeError('HTTP body renderer did not return a Response.');
  return result;
};

const applyHeaderOperation = (ctx: Context, operation: ResponseHeaderOperation): void => {
  if (operation.kind === 'header') {
    ctx.header(operation.name, operation.value, { append: operation.append });
    return;
  }
  match(operation)
    .with({ kind: 'remove-header' }, (op) => ctx.header(op.name, undefined))
    .with({ kind: 'cookie' }, (op) => setCookie(ctx, op.name, op.value, op.options))
    .with({ kind: 'delete-cookie' }, (op) => {
      deleteCookie(ctx, op.name, op.options);
    })
    .exhaustive();
};

const renderStream = (
  ctx: Context,
  reply: Extract<AnyHttpReply, { format: 'stream' | 'streamText' | 'sse' }>,
): Response => {
  ctx.status(reply.status);
  return match(reply)
    .with({ format: 'stream' }, (value) => stream(ctx, value.body.run, value.body.onError))
    .with({ format: 'streamText' }, (value) => streamText(ctx, value.body.run, value.body.onError))
    .with({ format: 'sse' }, (value) => streamSSE(ctx, value.body.run, value.body.onError))
    .exhaustive();
};

/** @throws {TypeError} */
export const renderHttpReply = (request: RequestContext, reply: AnyHttpReply): Response => {
  const ctx = createHonoContext(request.request);
  for (const operation of reply.headerOperations) applyHeaderOperation(ctx, operation);
  if (reply.format === 'json') return ctx.json(reply.body, reply.status, reply.headers);
  const result = match(reply)
    .with({ format: 'text' }, (value) => ctx.text(value.body, value.status))
    .with({ format: 'body' }, (value) => renderBody(ctx, value))
    .with({ format: 'redirect' }, (value) => ctx.redirect(value.body, value.status))
    .with({ format: 'empty' }, (value) => ctx.newResponse(null, { status: value.status }))
    .with({ format: 'stream' }, { format: 'streamText' }, { format: 'sse' }, (value) =>
      renderStream(ctx, value),
    )
    .exhaustive();
  return result;
};

const isResponse = (value: unknown): boolean =>
  value instanceof Response || Object.prototype.toString.call(value) === '[object Response]';

/** @throws {TypeError} */
export const renderReplyResult = (
  ctx: RequestContext,
  result: Response | AnyHttpReply | undefined,
): Response | undefined => {
  if (result === undefined) return undefined;
  if (result instanceof Response) return result;
  const reply = getHttpReply(result);
  if (reply) return renderHttpReply(ctx, reply);
  throw new TypeError('Expected Response or HttpReply.');
};

const returned = (response: Response, cause?: HttpExecutionResult): HttpExecutionResult =>
  cause ? { kind: 'returned', response, cause } : { kind: 'returned', response };

/** @throws {TypeError} */
export const renderMiddlewareOutput = (
  ctx: RequestContext,
  value: MiddlewareOutput | undefined,
  name: string,
): HttpExecutionResult => {
  if (value instanceof Response) return returned(value);
  const execution = match(value)
    .with({ kind: 'returned' }, { kind: 'thrown' }, (result) => result)
    .otherwise(() => undefined);
  if (execution && execution.response instanceof Response) return execution;
  const reply = getHttpReply(value);
  if (!reply)
    throw new TypeError(`Middleware '${name}' must return next(), Response or HttpReply.`);
  return returned(renderHttpReply(ctx, reply), reply.cause);
};

/** @throws {TypeError} */
export const renderControllerResult = (
  ctx: RequestContext,
  result: unknown,
): HttpExecutionResult => {
  const reply = getHttpReply(result);
  if (reply) return returned(renderHttpReply(ctx, reply), reply.cause);
  if (result instanceof ResponseBuilder)
    throw new TypeError(
      'Finish the response() builder with json(), text(), body(), redirect(), empty(), or a stream method.',
    );
  if (isResponse(result)) {
    throw new TypeError(
      'Controllers must return JSON data or response() reply data, not a native Response.',
    );
  }
  return returned(createHonoContext(ctx.request).json(result));
};
