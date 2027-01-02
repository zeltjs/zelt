import type { ContentfulStatusCode } from '../../../kernel';
import { HTTP_ERROR_RESPONSE } from '../../../kernel';
import type { RequestErrorReply } from '../error/error.types';
import type { HttpReply } from '../response';

type RequestFailureReply =
  | RequestErrorReply
  | HttpReply<
      {
        code: 'ASYNC_VALIDATION_UNSUPPORTED';
        message: string;
      },
      500
    >;

export const defineRequestError = <Context>(
  name: string,
  message: (context: Context) => string,
  reply: (context: Context, message: string) => RequestFailureReply,
) =>
  class extends Error {
    override readonly name = name;
    readonly reply: RequestFailureReply;
    readonly status: ContentfulStatusCode;

    constructor(
      readonly context: Context,
      options?: { status?: ContentfulStatusCode; cause?: unknown },
    ) {
      super(message(context), { cause: options?.cause });
      Object.defineProperty(this, HTTP_ERROR_RESPONSE, { value: true });
      this.reply = reply(context, this.message);
      this.status = options?.status ?? this.reply.status;
    }

    get res() {
      return this.getResponse();
    }

    getResponse() {
      return Response.json(this.reply.body, { status: this.status });
    }
  };
