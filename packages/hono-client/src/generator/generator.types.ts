import type { SourceContext } from '@zeltjs/decorator-metadata/inspect';

export type RouteInfo = Partial<
  Pick<import('@zeltjs/core').RouteInfo, 'middlewares' | 'errorHandlers' | 'authorizedRoles'>
> & {
  readonly method: string;
  readonly path: string;
  readonly fullPath: string;
  readonly methodName: string;
};

export type ControllerClass = new (...args: never[]) => object;

export type ControllerRouteInfo = {
  readonly controller: ControllerClass;
  readonly basePath: string;
  readonly name: string;
  readonly routes: readonly RouteInfo[];
};

export type HttpMetadata = {
  readonly controllers: readonly ControllerRouteInfo[];
};

export type StandardGenerateOptions = Pick<SourceContext, 'loadModule'> & {
  readonly distDir: string;
  portable?: false;
};

export type PortableGenerateOptions = Pick<SourceContext, 'loadModule'> & {
  readonly distDir: string;
  portable: true;
  readonly tsconfig: string;
  readonly projectRoot: string;
  readonly allowExternalImports?: readonly string[];
};

export type GenerateOptions = StandardGenerateOptions | PortableGenerateOptions;

export type HttpAppLike = {
  getMetadata: () => HttpMetadata;
};
