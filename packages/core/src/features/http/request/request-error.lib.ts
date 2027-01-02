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

export const defineRequestError = <Context, Reply extends RequestFailureReply>(
  name: string,
  message: (context: Context) => string,
  reply: (context: Context, message: string) => Reply,
): (new (
  context: Context,
  options?: ErrorOptions,
) => Error & {
  readonly context: Context;
  readonly reply: Reply;
  readonly status: Reply['status'];
  readonly res: Response;
  getResponse(): Response;
}) =>
  class extends Error {
    override readonly name = name;
    readonly reply: Reply;

    constructor(
      readonly context: Context,
      options?: ErrorOptions,
    ) {
      super(message(context), options);
      Object.defineProperty(this, HTTP_ERROR_RESPONSE, { value: true });
      this.reply = reply(context, this.message);
    }

    get status(): Reply['status'] {
      return this.reply.status;
    }

    get res() {
      return this.getResponse();
    }

    getResponse() {
      return Response.json(this.reply.body, { status: this.status });
    }
  };
