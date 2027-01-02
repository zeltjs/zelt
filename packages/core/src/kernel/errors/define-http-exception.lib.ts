import type { ContentfulStatusCode } from './http-status.types';

export const HTTP_ERROR_RESPONSE = Symbol('httpErrorResponse');

export class HTTPException extends Error {
  // Existing application handlers use instanceof to let request failures reach the default handler.
  static override [Symbol.hasInstance](value: unknown): boolean {
    return (
      // biome-ignore lint/complexity/noThisInStatic: Native instanceof must use the calling subclass as its receiver.
      super[Symbol.hasInstance](value) ||
      // biome-ignore lint/complexity/noThisInStatic: Only the base class accepts request errors.
      (this === HTTPException &&
        value instanceof Error &&
        Reflect.get(value, HTTP_ERROR_RESPONSE) === true)
    );
  }

  readonly res: Response | undefined;
  constructor(
    readonly status: ContentfulStatusCode = 500,
    options?: { message?: string; cause?: unknown; res?: Response },
  ) {
    super(options?.message, { cause: options?.cause });
    this.res = options?.res;
  }
  getResponse(): Response {
    if (this.res)
      return new Response(this.res.body, { status: this.status, headers: this.res.headers });
    return new Response(this.message, { status: this.status });
  }
}

type HttpExceptionOptions<TCtx> = {
  buildResponse?: (ctx: TCtx, status: ContentfulStatusCode, message: string) => Response;
};

export type HttpExceptionClass<TCtx> = {
  new (
    context: TCtx,
    options?: { status?: ContentfulStatusCode; cause?: unknown },
  ): HTTPException & {
    readonly name: string;
    readonly context: TCtx;
  };
};

export const defineHttpException = <TCtx>(
  errorName: string,
  defaultStatus: ContentfulStatusCode,
  messageFormatter: (ctx: TCtx) => string,
  options?: HttpExceptionOptions<TCtx>,
): HttpExceptionClass<TCtx> => {
  const buildResponse = options?.buildResponse;

  return class extends HTTPException {
    override readonly name = errorName;
    readonly context: TCtx;

    constructor(context: TCtx, opts?: { status?: ContentfulStatusCode; cause?: unknown }) {
      const status = opts?.status ?? defaultStatus;
      const message = messageFormatter(context);

      if (buildResponse) {
        super(status, {
          message,
          res: buildResponse(context, status, message),
          cause: opts?.cause,
        });
      } else {
        super(status, { message, cause: opts?.cause });
      }

      this.context = context;
      Object.setPrototypeOf(this, new.target.prototype);
    }
  } satisfies HttpExceptionClass<TCtx>;
};
