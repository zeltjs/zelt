import type {
  ControllerClass,
  HttpControllerMetadata,
  HttpMetadata,
  HttpMountableFeatureModule,
} from './http.types';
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
