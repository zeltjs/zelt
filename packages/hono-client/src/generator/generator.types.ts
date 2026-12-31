import type { SourceContext } from '@zeltjs/decorator-metadata/inspect';

export type RouteInfo = {
  readonly method: string;
  readonly path: string;
  readonly fullPath: string;
  readonly methodName: string;
  readonly sources?: ReturnType<typeof import('@zeltjs/core').routeResponseSources>;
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
  readonly tsconfig?: string;
};

export type PortableGenerateOptions = Pick<SourceContext, 'loadModule'> & {
  readonly distDir: string;
  portable: true;
  readonly tsconfig: string;
  readonly projectRoot: string;
  readonly allowExternalImports?: readonly string[];
};

export type GenerateOptions = StandardGenerateOptions | PortableGenerateOptions;

export type HttpAppLike = import('@zeltjs/core').HttpModuleRef;
