import type { Context, Env, Input } from 'hono';
import type { LifecycleManager, ResolverHandle } from '../../../kernel';
import { ZeltRouteConfigurationError } from '../../../kernel';
import {
  adaptMiddleware,
  attachSkippedMiddlewares,
  resolveIsolatedMiddleware,
} from '../middleware';
import { currentRoles, currentUser } from '../middleware/auth';
import type { HonoMiddleware } from '../middleware/middleware.types';
import { runInRequestContext, setHonoContext } from '../request';
import { hasBodySource, setBodySource, setPathParams } from '../request/injection';
import { renderControllerResult } from '../response/response-rendering.feature';
import type {
  ControllerClass,
  ControllerDefinition,
  RouteDefinition,
} from './routing-metadata.lib';

type MiddlewareContext = Context<Env, string, Input>;
type RouteHandler = (c: MiddlewareContext) => Promise<Response>;
const completeInjection = (): void => {};
type HonoRouter = {
  readonly get: (path: string, ...handlers: (HonoMiddleware | RouteHandler)[]) => unknown;
  readonly post: (path: string, ...handlers: (HonoMiddleware | RouteHandler)[]) => unknown;
  readonly put: (path: string, ...handlers: (HonoMiddleware | RouteHandler)[]) => unknown;
  readonly patch: (path: string, ...handlers: (HonoMiddleware | RouteHandler)[]) => unknown;
  readonly delete: (path: string, ...handlers: (HonoMiddleware | RouteHandler)[]) => unknown;
};

/** @throws {ZeltLifecycleStateError | ZeltRouteConfigurationError} */
const invokeHandler = (instance: object, methodName: string | symbol): unknown => {
  // Reflect.get returns `any` for dynamic keys; pinning the local to `unknown`
  // forces narrowing before any call, keeping the handler invocation typesafe.
  const value: unknown = Reflect.get(instance, methodName);
  if (typeof value !== 'function') {
    throw new ZeltRouteConfigurationError({ reason: 'invalid_route' });
  }
  const result: unknown = value.call(instance);
  return result;
};

/** @throws {ZeltContextNotAvailableError | ZeltLifecycleStateError | TypeError} */
const createAuthorizationMiddleware = (requiredRoles: readonly string[]): HonoMiddleware => {
  return (c, next) =>
    runInRequestContext(c, async () => {
      const user = currentUser();
      if (user === undefined) {
        return Response.json(
          { code: 'UNAUTHORIZED', message: 'Authentication required' },
          { status: 401 },
        );
      }

      if (requiredRoles.length > 0) {
        const userRoles = currentRoles();
        const hasRequiredRole = requiredRoles.some((role) => userRoles.includes(role));
        if (!hasRequiredRole) {
          return Response.json(
            { code: 'FORBIDDEN', message: 'Insufficient permissions' },
            { status: 403 },
          );
        }
      }

      await next();
      return undefined;
    });
};

/** @throws {ZeltContextNotAvailableError | ZeltLifecycleStateError | TypeError} */
const collectRouteMiddlewares = (
  { middlewares, authorizedRoles }: RouteDefinition,
  resolver: ResolverHandle,
): HonoMiddleware[] => {
  const chain = middlewares.map((input) =>
    adaptMiddleware(resolveIsolatedMiddleware(input, resolver)),
  );
  if (authorizedRoles) chain.push(createAuthorizationMiddleware(authorizedRoles));
  return chain;
};

// Populates the request context store before route-chained middlewares and
// the controller run. The router-level request injection normally ran
// earlier; this re-applies path params for the matched route (parent routers
// only see their mount-level params) and keeps bare buildRoutes() usage
// working by registering the lazy body source when nothing registered it yet.
/** @throws {ZeltContextNotAvailableError | BadRequestException} */
const injectRequest = (c: MiddlewareContext): void => {
  setHonoContext(c);
  if (!hasBodySource()) {
    setBodySource({
      contentType: c.req.header('content-type') ?? '',
      request: c.req.raw,
    });
  }
  setPathParams(c.req.param());
};

/** @throws {ZeltContextNotAvailableError | BadRequestException | TypeError} */
const createInjectionMiddleware = (): HonoMiddleware => {
  return (c, next) => {
    return runInRequestContext(c, () => {
      injectRequest(c);
      return next().then(completeInjection);
    });
  };
};

type RouteBuilderContext = {
  readonly middlewares: readonly HonoMiddleware[];
  readonly resolver: ResolverHandle;
  readonly lifecycle: LifecycleManager;
  readonly instanceCache: Map<ControllerClass, object>;
};

/** @throws {ZeltLifecycleStateError} */
const getOrCreateInstance = (
  ctx: RouteBuilderContext,
  controllerClass: ControllerClass,
): object => {
  const cached = ctx.instanceCache.get(controllerClass);
  if (cached) return cached;
  const instance = ctx.resolver.get(controllerClass);
  ctx.instanceCache.set(controllerClass, instance);
  return instance;
};

/** @throws {ZeltContextNotAvailableError | ZeltLifecycleStateError | BadRequestException | TypeError} */
const registerRoute = (
  hono: HonoRouter,
  ctx: RouteBuilderContext,
  controllerClass: ControllerClass,
  route: RouteDefinition,
): void => {
  const middlewares = collectRouteMiddlewares(route, ctx.resolver);
  let instance: object | undefined;

  /** @throws {AggregateError | ZeltContextNotAvailableError | ZeltReadyFailedError | ZeltLifecycleStateError | ZeltRouteConfigurationError | TypeError} */
  const handler = async (c: MiddlewareContext): Promise<Response> => {
    const controller = instance ?? getOrCreateInstance(ctx, controllerClass);
    instance = controller;
    await runInRequestContext(c, () => ctx.lifecycle.startupPending());

    const result = await runInRequestContext(c, () => invokeHandler(controller, route.methodName));
    return renderControllerResult(c, result);
  };

  attachSkippedMiddlewares(handler, route.skipped);

  const chain = [...ctx.middlewares, createInjectionMiddleware(), ...middlewares];
  const methods = {
    GET: () => hono.get(route.fullPath, ...chain, handler),
    POST: () => hono.post(route.fullPath, ...chain, handler),
    PUT: () => hono.put(route.fullPath, ...chain, handler),
    PATCH: () => hono.patch(route.fullPath, ...chain, handler),
    DELETE: () => hono.delete(route.fullPath, ...chain, handler),
  } as const;

  methods[route.method]();
};

export type BuildRoutesOptions = {
  readonly middlewares?: readonly HonoMiddleware[];
  readonly hono: HonoRouter;
  readonly controllers: readonly ControllerDefinition[];
  readonly resolver: ResolverHandle;
  readonly lifecycle: LifecycleManager;
};

/** @throws {ZeltContextNotAvailableError | ZeltLifecycleStateError | BadRequestException | TypeError} */
export const buildRoutes = (options: BuildRoutesOptions): void => {
  const ctx: RouteBuilderContext = {
    middlewares: options.middlewares ?? [],
    resolver: options.resolver,
    lifecycle: options.lifecycle,
    instanceCache: new Map(),
  };

  for (const { controller, routes } of options.controllers) {
    for (const route of routes) registerRoute(options.hono, ctx, controller, route);
  }
};
