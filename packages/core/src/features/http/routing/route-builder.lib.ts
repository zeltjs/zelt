import type { Context, Hono } from 'hono';
import type { LifecycleManager, ResolverHandle } from '../../../kernel';
import { captureContext, runInContext, ZeltRouteConfigurationError } from '../../../kernel';
import { injectRequest, withErrorHandlers } from '../http-execution.feature';
import type { Handler } from '../middleware';
import { composeMiddleware } from '../middleware';
import { currentRoles, currentUser } from '../middleware/auth';
import type { MiddlewareClass, Next } from '../middleware/middleware.types';
import { renderControllerResult } from '../response/response-rendering.feature';
import type { ResolvedRoute } from './resolve-routes.lib';
import type { ControllerClass } from './routing-metadata.lib';

type BuildRoutesOptions = {
  readonly hono: Hono;
  readonly routes: readonly ResolvedRoute[];
  readonly resolver: ResolverHandle;
  readonly lifecycle: LifecycleManager;
  readonly bootstrap?: (next: Next) => Promise<Response>;
  readonly defaults?: readonly MiddlewareClass[];
  readonly fallback?: (handler: Handler) => Handler;
};

/** @throws {ZeltContextNotAvailableError} */
const authorize = (auth: ResolvedRoute['authorization']) => {
  if (auth.kind === 'none') return undefined;
  if (currentUser() === undefined)
    return Response.json(
      { code: 'UNAUTHORIZED', message: 'Authentication required' },
      { status: 401 },
    );
  if (auth.roles.length) {
    const roles = currentRoles();
    if (!auth.roles.some((role) => roles.includes(role)))
      return Response.json(
        { code: 'FORBIDDEN', message: 'Insufficient permissions' },
        { status: 403 },
      );
  }
  return undefined;
};

/** @throws {TypeError} */
export const buildRoutes = ({
  hono,
  routes,
  resolver,
  lifecycle,
  bootstrap,
  defaults = [],
  fallback,
}: BuildRoutesOptions): void => {
  const endpoint = createEndpoint(resolver, lifecycle);
  /** @throws {TypeError} */
  const transport = (handler: Handler, route?: ResolvedRoute) => {
    const enabled = defaults.filter((input) => !route?.skippedDefaults.includes(input));
    const execute = composeMiddleware(enabled, resolver, fallback?.(handler) ?? handler);
    return async (c: Context) => {
      const ctx = { request: c.req.raw };
      /** @throws {ZeltContextNotAvailableError} */
      const run = () => {
        injectRequest(ctx, c.req.param());
        return execute(ctx);
      };
      return bootstrap ? bootstrap(run) : runInContext(run);
    };
  };
  for (const route of routes) {
    const dispatch = composeMiddleware(
      [...route.controllerMiddlewares, ...route.methodMiddlewares],
      resolver,
      endpoint(route),
    );
    const handler = route.scopes.reduceRight<Handler>(
      (next, scope) =>
        withErrorHandlers(
          scope.errorHandlers,
          resolver,
          composeMiddleware(scope.middlewares, resolver, next),
        ),
      dispatch,
    );
    hono.on(route.method, route.fullPath, transport(handler, route));
  }
  hono.notFound(transport(async () => new Response('404 Not Found', { status: 404 })));
};

const createEndpoint = (resolver: ResolverHandle, lifecycle: LifecycleManager) => {
  const instances = new Map<ControllerClass, object>();
  const endpoint =
    (route: ResolvedRoute): Handler =>
    async (ctx) => {
      const rejected = authorize(route.authorization);
      if (rejected) return rejected;
      const controller = instances.get(route.controller) ?? resolver.get(route.controller);
      instances.set(route.controller, controller);
      const scope = captureContext();
      await lifecycle.startupPending();
      const result: unknown = await scope.run(() => {
        const method: unknown = Reflect.get(controller, route.methodName);
        if (typeof method !== 'function')
          throw new ZeltRouteConfigurationError({ reason: 'invalid_route' });
        const value: unknown = method.call(controller);
        return value;
      });
      return renderControllerResult(ctx, result);
    };
  return endpoint;
};
