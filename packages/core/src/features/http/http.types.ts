import type { FeatureManagedClass, FeatureName, RuntimeFeature } from '../../app';
import type { ErrorHandlerClass, MiddlewareInput } from './middleware/middleware.types';

export type ControllerClass = new (...args: never[]) => object;

export type HttpModuleRef = { readonly blueprint: () => HttpBlueprint };
export type HttpStaticCapabilities = HttpModuleRef & HttpBlueprint;
export type HttpBlueprint = {
  readonly path: string;
  readonly getControllers: () => readonly ControllerClass[];
  readonly getMiddlewares: () => readonly MiddlewareInput[];
  readonly getErrorHandlers: () => readonly ErrorHandlerClass[];
  readonly getChildren: () => readonly HttpModuleRef[];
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

export type HttpMountableFeatureModule = HttpModuleRef & {
  readonly path: string;
  readonly featureClasses: () => readonly FeatureManagedClass[];
  readonly runtimeFeatures?: () => readonly RuntimeFeature[];
};

export type HttpModuleOptions<TName extends string = 'http'> = {
  readonly name?: TName & FeatureName<TName>;
  readonly path?: string;
  readonly controllers?: readonly ControllerClass[];
  readonly middlewares?: readonly MiddlewareInput[];
  readonly errorHandlers?: readonly ErrorHandlerClass[];
  readonly children?: readonly HttpMountableFeatureModule[];
};

export type HttpCapabilities = Pick<HttpMountableCapabilities, 'fetch' | 'request'>;

export type HttpChildOptions = HttpModuleOptions<string>;
export type HttpOptions = HttpModuleOptions<string>;
