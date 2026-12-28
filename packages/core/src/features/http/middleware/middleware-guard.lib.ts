import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import { findTargetHandler } from 'hono/utils/handler';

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

export type SkippedMiddlewareSets = {
  readonly classLevel: ReadonlySet<MiddlewareIdentifier>;
  readonly methodLevel: ReadonlySet<MiddlewareIdentifier>;
};

const skippedByHandler = new WeakMap<object, SkippedMiddlewareSets>();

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

export const attachSkippedMiddlewares = (handler: object, skipped: SkippedMiddlewareSets): void => {
  skippedByHandler.set(handler, skipped);
};

const skippedByContext = new WeakMap<Context, SkippedMiddlewareSets | false>();

const findSkippedMiddlewares = (c: Context): SkippedMiddlewareSets | undefined => {
  for (const route of matchedRoutes(c)) {
    // route() mounting may wrap handlers for error-handler scoping;
    // findTargetHandler unwraps to the function the skip set was attached to.
    const skipped = skippedByHandler.get(findTargetHandler(route.handler));
    if (skipped) return skipped;
  }
  return undefined;
};

const getSkippedMiddlewares = (c: Context): SkippedMiddlewareSets | undefined => {
  const cached = skippedByContext.get(c);
  if (cached !== undefined) return cached === false ? undefined : cached;
  const skipped = findSkippedMiddlewares(c);
  skippedByContext.set(c, skipped ?? false);
  return skipped;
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
  },
): HonoMiddleware => {
  return async (c, next) => {
    const skipped = getSkippedMiddlewares(c);
    if (shouldSkipMiddleware(skipped, identifier, options?.skipScope ?? 'default')) return next();
    const result = await middleware(c, next);
    if (
      result &&
      (result instanceof Response || Object.prototype.toString.call(result) === '[object Response]')
    ) {
      c.res = result;
    }
  };
};

// A matched controller may never run if an earlier handler responds.
// Only a response from the exempt endpoint can opt out of default headers.
export const guardSecurityHeaders =
  (identifier: MiddlewareIdentifier, middleware: HonoMiddleware): HonoMiddleware =>
  async (c, next) => {
    if (!shouldSkipMiddleware(getSkippedMiddlewares(c), identifier, 'default'))
      return middleware(c, next);
    await next();
    const route = matchedRoutes(c)[c.req.routeIndex];
    const skipped = route && skippedByHandler.get(findTargetHandler(route.handler));
    if (!shouldSkipMiddleware(skipped, identifier, 'default')) {
      await middleware(c, async () => {});
    }
  };

const APPLIED_MIDDLEWARES = /* @__PURE__ */ createContextKey<
  Set<MiddlewareIdentifier | HonoMiddleware>
>('zelt:applied-middlewares');

// Security defaults are shared across routers. Module registrations instead
// share one identity across their targets, even if several patterns match.
/** @throws {ZeltContextNotAvailableError | TypeError} */
export const oncePerRequest = (
  identifier: MiddlewareIdentifier | HonoMiddleware,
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
      return middleware(c, next);
    });
  };
};
