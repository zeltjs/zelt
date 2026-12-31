import type { ResolverHandle } from '../../../kernel';
import {
  captureContext,
  ZeltContextNotAvailableError,
  ZeltMiddlewareExecutionError,
} from '../../../kernel';
import { activeRequest } from '../request';
import { recordMiddlewareOptions, recordMiddlewareValue } from '../request/injection';
import type { HttpExecutionResult } from '../response/http-reply.types';
import { renderMiddlewareOutput } from '../response/response-rendering.feature';
import type { MiddlewareClass, MiddlewareInput, RequestContext } from './middleware.types';

export type Handler = (ctx: RequestContext) => Promise<HttpExecutionResult>;

const discardBody = (unused: Response | undefined, selected?: Response) => {
  const body = unused?.body;
  if (body && body !== selected?.body && !body.locked && !unused.bodyUsed) {
    // A tee can wait for the other branch, so cleanup must not block delivery.
    void body.cancel().catch(() => undefined);
  }
};

/** @throws {TypeError} */
const resolveInstance = (cls: MiddlewareClass, resolver: ResolverHandle) => {
  const instance = resolver.get(cls);
  if (typeof instance.use !== 'function')
    throw new TypeError('Invalid middleware class. Missing use() method.');
  return instance;
};

/** @throws {TypeError} */
export const composeMiddleware = (
  inputs: readonly MiddlewareInput[],
  resolver: ResolverHandle,
  handler: Handler,
  protect: (handler: Handler) => Handler = (handler) => handler,
): Handler =>
  inputs.reduceRight<Handler>((downstream, input) => {
    const cls = typeof input === 'function' ? input : input.middleware;
    const instance = resolveInstance(cls, resolver);
    return protect(async (ctx) => {
      const captured = captureContext();
      const restore =
        typeof input === 'function'
          ? undefined
          : recordMiddlewareOptions(input.middleware, input.options);
      let active = true;
      let called = false;
      let inner: HttpExecutionResult | undefined;
      let selected: HttpExecutionResult | undefined;
      /** @throws {ZeltContextNotAvailableError | ZeltMiddlewareExecutionError} */
      const next = async (...args: unknown[]) => {
        if (!active)
          throw new ZeltContextNotAvailableError({ primitive: 'next', requiredContext: 'entry' });
        if (called)
          throw new ZeltMiddlewareExecutionError({
            reason: 'next_called_multiple_times',
            middlewareName: cls.name,
          });
        called = true;
        const scope = activeRequest() === ctx ? captureContext() : captured;
        return scope.run(async () => {
          if (args.length) recordMiddlewareValue(input, args[0]);
          inner = await downstream(ctx);
          if (!active) discardBody(inner.response, selected?.response);
          return inner;
        });
      };
      try {
        const result = await instance.use(next);
        selected = renderMiddlewareOutput(ctx, result, cls.name);
        return selected;
      } finally {
        active = false;
        if (restore) captured.run(restore);
        discardBody(inner?.response, selected?.response);
      }
    });
  }, handler);
