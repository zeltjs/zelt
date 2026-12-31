import type {
  ContentfulStatusCode,
  HttpExecutionResult,
  HttpReply,
  HttpReplyFormat,
  HttpStatusCode,
  RedirectStatusCode,
  ReplyOptions,
  ResponseHeaderOperation,
  StreamBody,
  ZeltSSEWriter,
} from './http-reply.types';
import { HTTP_REPLY_BRAND } from './http-reply.types';

export abstract class ReplyData<T, S extends HttpStatusCode, F extends HttpReplyFormat>
  implements HttpReply<T, S, F>
{
  get [HTTP_REPLY_BRAND](): true {
    return true;
  }

  readonly headerOperations: readonly ResponseHeaderOperation[];
  readonly cause: HttpExecutionResult | undefined;
  constructor(
    readonly status: S,
    readonly format: F,
    readonly body: T,
    options: ReplyOptions,
    readonly headers?: Readonly<Record<string, string>>,
  ) {
    this.cause = options.cause;
    this.headerOperations = options.headerOperations;
  }
}

export class JsonReply<T, S extends ContentfulStatusCode> extends ReplyData<T, S, 'json'> {
  constructor(status: S, body: T, options: ReplyOptions, headers?: Record<string, string>) {
    super(status, 'json', body, options, headers ? { ...headers } : undefined);
  }
}

export class TextReply<T extends string, S extends ContentfulStatusCode> extends ReplyData<
  T,
  S,
  'text'
> {
  constructor(status: S, body: T, options: ReplyOptions) {
    super(status, 'text', body, options);
  }
}

export class BodyReply<T extends BodyInit, S extends ContentfulStatusCode> extends ReplyData<
  T,
  S,
  'body'
> {
  constructor(status: S, body: T, options: ReplyOptions) {
    super(status, 'body', body, options);
  }
}

export class RedirectReply<S extends RedirectStatusCode> extends ReplyData<string, S, 'redirect'> {
  constructor(status: S, url: string, options: ReplyOptions) {
    super(status, 'redirect', url, options);
  }
}

export class EmptyReply<S extends HttpStatusCode> extends ReplyData<undefined, S, 'empty'> {
  constructor(status: S, options: ReplyOptions) {
    super(status, 'empty', undefined, options);
  }
}

export class StreamReply<
  S extends ContentfulStatusCode,
  F extends 'stream' | 'streamText',
> extends ReplyData<StreamBody, S, F> {}

export class SSEReply<S extends ContentfulStatusCode> extends ReplyData<
  StreamBody<ZeltSSEWriter>,
  S,
  'sse'
> {
  constructor(status: S, body: StreamBody<ZeltSSEWriter>, options: ReplyOptions) {
    super(status, 'sse', body, options);
  }
}
