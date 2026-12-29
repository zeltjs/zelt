import type { Hono } from 'hono';
import { ZeltRouteConfigurationError } from '../../kernel';
import type {
  HttpControllerMetadata,
  HttpMetadata,
  HttpMountableFeatureModule,
  HttpMountableRouter,
} from './http.types';
import type { HonoMiddleware } from './middleware/middleware.types';
import type { ControllerDefinition, RouteDefinition, RouteInfo } from './routing';

// A module that delegates its blueprint to another module has already been recorded by it, so
// only modules not yet at the front are added.
export const mountControllerMetadata = (
  info: HttpControllerMetadata,
  module: HttpMountableFeatureModule,
): HttpControllerMetadata =>
  info.modules[0] === module ? info : { ...info, modules: [module, ...info.modules] };

export const controllerMetadata = ({
  controller,
  basePath,
  routes: definitions,
}: ControllerDefinition): HttpControllerMetadata => {
  const routes: RouteInfo[] = [];
  const symbolRoutes: RouteDefinition<symbol>[] = [];
  for (const route of definitions) {
    const { methodName } = route;
    if (typeof methodName === 'string') routes.push({ ...route, methodName });
    else symbolRoutes.push({ ...route, methodName });
  }
  return {
    controller,
    basePath,
    name: controller.name,
    modules: [],
    routes,
    ...(symbolRoutes.length ? { symbolRoutes } : {}),
  };
};

export type LocalRouter = {
  readonly router: Hono;
  readonly mount: (child: HttpMountableRouter, metadata: HttpMetadata) => void;
};

const routeTargets = (metadata: HttpMetadata) =>
  metadata.controllers.flatMap(({ routes, symbolRoutes = [] }) =>
    [...routes, ...symbolRoutes].map(({ method, fullPath }) => ({ method, path: fullPath })),
  );

const routeKey = ({ method, path }: { method: string; path: string }) => `${method} ${path}`;

/** @throws {ZeltRouteConfigurationError} */
export const moduleRouter = (
  router: Hono,
  middlewares: readonly HonoMiddleware[],
): LocalRouter => ({
  router,
  mount(child, metadata) {
    const start = router.routes.length;
    for (const { method, path } of routeTargets(metadata)) {
      for (const middleware of middlewares) router.on(method, path, middleware);
    }
    // Compare registrations after Hono has applied the same mount prefix to both.
    // Actual registrations must never extend the scope declared by the child.
    const declared = new Set(router.routes.slice(start).map(routeKey));
    const offset = router.routes.length;
    Reflect.apply(router.route, router, ['/', child]);
    const actual = new Set(router.routes.slice(offset).map(routeKey));
    for (const route of actual) {
      if (!declared.has(route))
        throw new ZeltRouteConfigurationError({ reason: 'undeclared_route', route });
    }
    for (const route of declared) {
      if (!actual.has(route))
        throw new ZeltRouteConfigurationError({ reason: 'missing_route', route });
    }
  },
});
