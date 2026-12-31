import type { ContentfulStatusCode, HttpStatusCode } from '../../../kernel';

export type {
  ContentfulStatusCode,
  EmptyStatusCode,
  HttpStatusCode,
} from '../../../kernel';
export type RedirectStatusCode = 301 | 302 | 303 | 307 | 308;

export type CookieOptions = {
  readonly domain?: string;
  readonly expires?: Date;
  readonly httpOnly?: boolean;
  readonly maxAge?: number;
  readonly path?: string;
  readonly secure?: boolean;
  readonly sameSite?: 'Strict' | 'Lax' | 'None';
};

export type HeaderOptions = { readonly type?: 'override' | 'append' };

export type ResponseHeaderOperation =
  | {
      kind: 'header';
      readonly name: string;
      readonly value: string;
      readonly append: boolean;
    }
  | { kind: 'remove-header'; readonly name: string }
  | {
      kind: 'cookie';
      readonly name: string;
      readonly value: string;
      readonly options: CookieOptions;
    }
  | { kind: 'delete-cookie'; readonly name: string; readonly options: CookieOptions };

export type ZeltStreamWriter = {
  readonly aborted: boolean;
  readonly closed: boolean;
  write(input: Uint8Array | string): Promise<ZeltStreamWriter>;
  writeln(input: string): Promise<ZeltStreamWriter>;
  sleep(ms: number): Promise<unknown>;
  close(): Promise<void>;
  pipe(body: ReadableStream): Promise<void>;
  onAbort(listener: () => void | Promise<void>): void;
  abort(): void;
};

export type ZeltSSEMessage = {
  readonly data: string | Promise<string>;
  readonly event?: string;
  readonly id?: string;
  readonly retry?: number;
};

export type ZeltSSEWriter = ZeltStreamWriter & {
  writeSSE(message: ZeltSSEMessage): Promise<void>;
};

export type StreamBody<Writer = ZeltStreamWriter> = {
  readonly run: (writer: Writer) => Promise<void>;
  readonly onError: ((error: Error, writer: Writer) => Promise<void>) | undefined;
};

export type HttpReplyFormat =
  | 'json'
  | 'text'
  | 'body'
  | 'redirect'
  | 'empty'
  | 'stream'
  | 'streamText'
  | 'sse';

export const HTTP_REPLY_BRAND: unique symbol = Symbol('zelt:http-reply');

export type HttpExecutionResult =
  | { kind: 'returned'; readonly response: Response; readonly cause?: HttpExecutionResult }
  | { kind: 'thrown'; readonly response: Response; readonly error: unknown };

export type ReplyOptions = {
  readonly headerOperations: readonly ResponseHeaderOperation[];
  readonly cause?: HttpExecutionResult | undefined;
};

export type HttpReply<
  T,
  S extends HttpStatusCode = 200,
  F extends HttpReplyFormat = 'json',
> = ReplyOptions & {
  [HTTP_REPLY_BRAND]: true;
  readonly status: S;
  readonly format: F;
  readonly body: T;
  readonly headers?: Readonly<Record<string, string>> | undefined;
};

export type TypedResponse<
  T,
  S extends HttpStatusCode = 200,
  F extends HttpReplyFormat = 'json',
> = HttpReply<T, S, F>;

export type AnyHttpReply =
  | HttpReply<unknown, ContentfulStatusCode, 'json'>
  | HttpReply<string, ContentfulStatusCode, 'text'>
  | HttpReply<BodyInit, ContentfulStatusCode, 'body'>
  | HttpReply<string, RedirectStatusCode, 'redirect'>
  | HttpReply<undefined, HttpStatusCode, 'empty'>
  | HttpReply<StreamBody, ContentfulStatusCode, 'stream' | 'streamText'>
  | HttpReply<StreamBody<ZeltSSEWriter>, ContentfulStatusCode, 'sse'>;
