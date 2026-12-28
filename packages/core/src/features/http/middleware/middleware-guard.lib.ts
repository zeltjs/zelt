import type { ResolverHandle } from '../../../kernel';
import {
  captureContext,
  createContextKey,
  getInternal,
  setInternal,
  ZeltContextNotAvailableError,
} from '../../../kernel';
import { isCurrentRequest, recordRequestScope, runInRequestContext } from '../request';
import { recordMiddlewareOptions, recordMiddlewareValue } from '../request/injection';
import type { AnyHttpReply } from '../response/http-reply.types';
import { renderReplyResult } from '../response/response-rendering.feature';
import type {
  HonoMiddleware,
  MiddlewareIdentifier,
  MiddlewareInput,
  NativeMiddlewareClass,
  RequestContext,
} from './middleware.types';

import type { SkippedMiddlewareSets } from './middleware-match.lib';
import { asMiddleware, getMiddlewareMatch } from './middleware-match.lib';

export { attachSkippedMiddlewares } from './middleware-match.lib';

type MiddlewareSkipScope = 'default' | 'method';

const hasUseMethod = (proto: unknown): boolean => {
  if (proto === null || proto === undefined) return false;
  if (typeof proto !== 'object') return false;
  return typeof Reflect.get(proto, 'use') === 'function';
};

const checkMiddlewareClass = (input: MiddlewareInput): boolean =>
  typeof input === 'function' && input.prototype !== undefined && hasUseMethod(input.prototype);

const completeNext = (): void => {};

/** @throws {TypeError} */
const renderMiddlewareResult = (
  ctx: RequestContext,
  result: Response | AnyHttpReply | undefined,
): Response | undefined => renderReplyResult(ctx, result);

export const middlewareIdentity = (input: MiddlewareInput): MiddlewareIdentifier => {
  if (typeof input === 'function') return input;
  return input.middleware;
};

// Wraps Hono's zero-arg next() so middleware can pass a value through
// next(value); arguments.length distinguishes an explicit next(undefined) — a
// legitimate Next<undefined> contract — from a bare next(). Values are keyed
// by the registered value itself: for a binding, the bound object, never its
// class, which would collide two bindings of the same class.
/** @throws {ZeltContextNotAvailableError} */
const captureNextValue = (
  key: MiddlewareInput,
  next: () => Promise<void>,
  ctx: RequestContext,
  isActive: () => boolean,
): ((...args: unknown[]) => Promise<void>) => {
  const captured = captureContext();
  return (...args: unknown[]) => {
    if (!isActive()) {
      return (async () => {
        throw new ZeltContextNotAvailableError({ primitive: 'next', requiredContext: 'entry' });
      })();
    }
    const scope = isCurrentRequest(ctx) ? captureContext() : captured;
    return scope.run(async () => {
      if (args.length > 0) {
        recordMiddlewareValue(key, args[0]);
      }
      const restoreScope = recordRequestScope(ctx, scope);
      try {
        await next();
      } finally {
        // Re-entry after next must not revive a finished storage or transaction scope.
        restoreScope();
      }
    });
  };
};

/** @throws {ZeltContextNotAvailableError | ZeltLifecycleStateError | TypeError} */
export const resolveMiddleware = (
  middleware: MiddlewareInput,
  resolver: ResolverHandle,
): HonoMiddleware => {
  if (typeof middleware === 'function') {
    if (!checkMiddlewareClass(middleware)) {
      throw new TypeError('Invalid middleware class. Missing use() method.');
    }
    const instance = resolver.get(middleware);
    return (c, next) =>
      runInRequestContext(c, async () => {
        let active = true;
        try {
          const result = await instance.use(captureNextValue(middleware, next, c, () => active));
          return renderMiddlewareResult(c, result);
        } finally {
          active = false;
        }
      });
  }
  if (!checkMiddlewareClass(middleware.middleware)) {
    throw new TypeError('Invalid middleware class. Missing use() method.');
  }
  const instance = resolver.get(middleware.middleware);
  return (c, next) =>
    runInRequestContext(c, async () => {
      const captured = captureContext();
      let active = true;
      // recordMiddlewareOptions's contract: restore in a finally around the WHOLE
      // use() call, not just after next() — see its doc for why.
      const restoreOptions = recordMiddlewareOptions(middleware.middleware, middleware.options);
      try {
        const result = await instance.use(captureNextValue(middleware, next, c, () => active));
        return renderMiddlewareResult(c, result);
      } finally {
        active = false;
        captured.run(restoreOptions);
      }
    });
};

// Built-in Hono middleware already returns a transport Response. Its type excludes
// reply data, so it does not need a second asynchronous rendering step.
/** @throws {ZeltContextNotAvailableError | TypeError} */
export const resolveNativeMiddleware = (
  middleware: NativeMiddlewareClass,
  resolver: ResolverHandle,
): HonoMiddleware => {
  const instance = resolver.get(middleware);
  return (c, next) =>
    runInRequestContext(c, async () => {
      let active = true;
      try {
        return await instance.use(captureNextValue(middleware, next, c, () => active));
      } finally {
        active = false;
      }
    });
};

const shouldSkipMiddleware = (
  skipped: SkippedMiddlewareSets | undefined,
  identifier: MiddlewareIdentifier,
  scope: MiddlewareSkipScope,
): boolean => {
  if (!skipped) return false;
  if (scope === 'method') return skipped.methodLevel.has(identifier);
  return skipped.classLevel.has(identifier) || skipped.methodLevel.has(identifier);
};

// Skip is decided here, at execution time, against the matched endpoint's
// declaration — registration never filters middlewares, so inherited (use)
// and route-chained middlewares share a single skip semantics.
export const guardMiddleware = (
  identifier: MiddlewareIdentifier,
  middleware: HonoMiddleware,
  options?: {
    readonly skipScope?: MiddlewareSkipScope;
    readonly moduleEnd?: HonoMiddleware;
  },
): HonoMiddleware => {
  const scope = options?.skipScope ?? 'default';
  return asMiddleware(async (c, next) => {
    const match = getMiddlewareMatch(c);
    if (match.outside || shouldSkipMiddleware(match.skipped, identifier, scope)) return next();
    const result = await middleware(c, next);
    if (
      result &&
      (result instanceof Response || Object.prototype.toString.call(result) === '[object Response]')
    ) {
      c.res = result;
    }
  }, options?.moduleEnd);
};

const APPLIED_MIDDLEWARES = /* @__PURE__ */ createContextKey<Set<MiddlewareIdentifier>>(
  'zelt:applied-middlewares',
);

// Every router level registers the built-in security middlewares; this guard
// keeps one identity to one run per request regardless of nesting depth.
/** @throws {ZeltContextNotAvailableError | TypeError} */
export const applySecurityOnce = (
  identifier: MiddlewareIdentifier,
  middleware: HonoMiddleware,
): HonoMiddleware => {
  return (c, next) => {
    return runInRequestContext(c, () => {
      const existing = getInternal(APPLIED_MIDDLEWARES);
      if (existing) {
        if (existing.has(identifier)) return next().then(completeNext);
        existing.add(identifier);
      } else {
        setInternal(APPLIED_MIDDLEWARES, new Set([identifier]));
      }
      const match = getMiddlewareMatch(c);
      // When a foreign handler can answer first, only the response tells
      // us whether the controller's header exclusion was reached.
      if (!match.skipped && shouldSkipMiddleware(match.controller, identifier, 'default')) {
        return next().then(async () => {
          if (shouldSkipMiddleware(getMiddlewareMatch(c).skipped, identifier, 'default')) return;
          await middleware(c, async () => {});
        });
      }
      return middleware(c, next);
    });
  };
};
