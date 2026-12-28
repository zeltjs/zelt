import type { Hono } from 'hono';
import type {
  ControllerClass,
  HttpControllerMetadata,
  HttpMetadata,
  HttpMountableFeatureModule,
  HttpMountableRouter,
} from './http.types';
import type { HonoMiddleware } from './middleware/middleware.types';
import type { ControllerRouteInfo } from './routing';
import { collectControllerRouteInfo, joinPath } from './routing';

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

type Registration = {
  readonly run: HonoMiddleware;
  readonly guarded: HonoMiddleware;
};

const routeTargets = (routes: Hono['routes'], metadata: HttpMetadata) => {
  const targets = new Map<string, { method: string; path: string; declared: boolean }>();
  for (const controller of metadata.controllers) {
    for (const { method, fullPath } of controller.routes) {
      targets.set(`${method} ${fullPath}`, { method, path: fullPath, declared: true });
    }
  }
  // Hono handlers without a controller have no @SkipMiddleware declaration.
  // Wildcard use() entries include request bootstrap and aren't endpoints.
  for (const { method, path } of routes) {
    if (method === 'ALL' && path.endsWith('*')) continue;
    const key = `${method} ${path}`;
    if (!targets.has(key)) targets.set(key, { method, path, declared: false });
  }
  return targets.values();
};

export const moduleRouter = (
  Hono: typeof import('hono').Hono,
  router: Hono,
  registrations: readonly Registration[],
): LocalRouter => ({
  router,
  mount(child, metadata) {
    if (registrations.length > 0) {
      for (const { method, path, declared } of routeTargets(
        child instanceof Hono ? child.routes : [],
        metadata,
      )) {
        for (const middleware of registrations) {
          router.on(method, path, declared ? middleware.guarded : middleware.run);
        }
      }
    }
    Reflect.apply(router.route, router, ['/', child]);
  },
});
