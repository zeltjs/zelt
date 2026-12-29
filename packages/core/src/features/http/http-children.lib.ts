import type { Hono } from 'hono';
import { ZeltRouteConfigurationError } from '../../kernel';
import type {
  ControllerClass,
  HttpControllerMetadata,
  HttpMetadata,
  HttpMountableFeatureModule,
  HttpMountableRouter,
} from './http.types';
import type { HonoMiddleware } from './middleware/middleware.types';
import type { ControllerRouteInfo } from './routing';
import { collectControllerRouteInfo, getRouteMetadata, joinPath } from './routing';

export const prefixControllerMetadata = <T extends ControllerRouteInfo>(
  info: T,
  prefix: string,
): T => {
  if (prefix === '/' || prefix === '') return info;
  return {
    ...info,
    basePath: joinPath(prefix, info.basePath),
    routes: info.routes.map((route) => ({
      ...route,
      fullPath: joinPath(prefix, route.fullPath),
    })),
  };
};

export const prefixHttpMetadata = (metadata: HttpMetadata, prefix: string): HttpMetadata => ({
  controllers: metadata.controllers.map((controller) =>
    prefixControllerMetadata(controller, prefix),
  ),
});

// A module that delegates its blueprint to another module has already been recorded by it, so
// only modules not yet at the front are added.
export const mountControllerMetadata = (
  info: HttpControllerMetadata,
  module: HttpMountableFeatureModule,
): HttpControllerMetadata =>
  info.modules[0] === module ? info : { ...info, modules: [module, ...info.modules] };

export const collectOwnControllerMetadata = (
  controllers: readonly ControllerClass[],
  prefix: string,
): readonly HttpControllerMetadata[] =>
  controllers.map((controller) => ({
    ...prefixControllerMetadata(collectControllerRouteInfo(controller), prefix),
    controller,
    modules: [],
  }));

export type LocalRouter = {
  readonly router: Hono;
  readonly mount: (child: HttpMountableRouter, metadata: HttpMetadata) => void;
};

// Code generators expose only named methods. HTTP dispatch also supports
// symbol methods, so use the controller declarations at their mounted paths.
const routeTargets = (metadata: HttpMetadata) =>
  metadata.controllers.flatMap(({ controller, basePath }) =>
    getRouteMetadata(controller).map(({ method, path }) => ({
      method,
      path: joinPath(basePath, path),
    })),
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
