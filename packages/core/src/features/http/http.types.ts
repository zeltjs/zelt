import type { FeatureName, ServiceResolver } from '../../app';
import type { ErrorHandlerClass, MiddlewareInput } from './middleware/middleware.types';
import type { ControllerClass, ControllerDefinition, ControllerRouteInfo } from './routing';

export type { ControllerClass } from './routing';

export type HttpControllerMetadata = ControllerRouteInfo & {
  readonly controller: ControllerClass;
  // Outermost first. Lets tools tell which module a route belongs to, which the class alone
  // cannot when the same class or class name is mounted by several modules.
  readonly modules: readonly HttpMountableFeatureModule[];
};

export type HttpMetadata = {
  readonly controllers: readonly HttpControllerMetadata[];
};

export type HttpStaticCapabilities = {
  readonly getControllers: () => readonly ControllerClass[];
  readonly getMetadata: () => HttpMetadata;
};

export type HttpMountableRouter = {
  readonly fetch: (request: Request) => Response | Promise<Response>;
};

export type HttpMountableCapabilities = {
  readonly router: HttpMountableRouter;
  readonly fetch: (request: Request) => Promise<Response>;
  readonly request: (input: string | Request, init?: RequestInit) => Promise<Response>;
};

export type HttpFeatureCapabilities = HttpMountableCapabilities;

// Parents bind middleware from the declared controllers. The self-contained
// router must expose the same methods and paths, with its own prefix applied,
// so mounting cannot introduce an unprotected route or intercept a sibling.
export type HttpMountableFeatureModule = {
  readonly path: string;
  readonly featureClasses: () => readonly ControllerClass[];
  readonly blueprint: () => HttpStaticCapabilities;
  readonly realize: (resolver: ServiceResolver) => Promise<HttpMountableCapabilities>;
};

export type HttpModuleOptions<TName extends string = 'http'> = {
  readonly name?: TName & FeatureName<TName>;
  readonly path?: string;
  readonly controllers?: readonly ControllerClass[];
  readonly middlewares?: readonly MiddlewareInput[];
  readonly errorHandlers?: readonly ErrorHandlerClass[];
  readonly children?: readonly HttpMountableFeatureModule[];
};

export type LocalRouterOptions = Required<
  Pick<HttpModuleOptions, 'path' | 'middlewares' | 'errorHandlers'>
> & {
  readonly controllers: readonly ControllerDefinition[];
};

export type HttpCapabilities = Pick<HttpMountableCapabilities, 'fetch' | 'request'>;

export type HttpChildOptions = HttpModuleOptions<string>;
export type HttpOptions = HttpModuleOptions<string>;
