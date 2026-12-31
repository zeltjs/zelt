import { ZeltDecoratorUsageError, ZeltRouteConfigurationError } from '../../../kernel';
import type { HttpModuleRef, HttpStaticCapabilities } from '../http.types';
import type {
  ErrorHandlerClass,
  MiddlewareIdentifier,
  MiddlewareInput,
} from '../middleware/middleware.types';
import { joinPath } from './path-utils.lib';
import type { ControllerClass, HttpMethod } from './routing-metadata.lib';
import {
  getAuthorizedMetadata,
  getControllerMetadata,
  getControllerMiddlewareMetadata,
  getControllerSkipMiddlewareMetadata,
  getMethodMiddlewareMetadata,
  getRouteMetadata,
  getSkipMiddlewareMetadata,
} from './routing-metadata.lib';

export type RouteScope = {
  readonly module: HttpModuleRef;
  readonly path: string;
  readonly middlewares: readonly MiddlewareInput[];
  readonly errorHandlers: readonly ErrorHandlerClass[];
};
export type ResolvedRoute = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly fullPath: string;
  readonly controller: ControllerClass;
  readonly basePath: string;
  readonly methodName: string | symbol;
  readonly scopes: readonly [RouteScope, ...RouteScope[]];
  readonly controllerMiddlewares: readonly MiddlewareInput[];
  readonly methodMiddlewares: readonly MiddlewareInput[];
  readonly skippedDefaults: readonly MiddlewareIdentifier[];
  readonly authorization:
    | { kind: 'none' }
    | { kind: 'authenticated'; readonly roles: readonly string[] };
};

/** @throws {ZeltDecoratorUsageError} */
export const requireController = (controller: ControllerClass) => {
  const meta = getControllerMetadata(controller);
  if (!meta)
    throw new ZeltDecoratorUsageError({
      decoratorName: 'Controller',
      reason: 'missing_decorator',
      targetName: controller.name,
    });
  return meta;
};

/** @throws {ZeltRouteConfigurationError} */
const walk = (
  root: HttpStaticCapabilities,
  visit: (node: HttpStaticCapabilities, parents: readonly HttpStaticCapabilities[]) => void,
) => {
  /** @throws {ZeltRouteConfigurationError} */
  const traverse = (node: HttpStaticCapabilities, parents: readonly HttpStaticCapabilities[]) => {
    if (parents.some((p) => p.module === node.module))
      throw new ZeltRouteConfigurationError({ reason: 'module_cycle', route: node.path });
    visit(node, parents);
    for (const child of node.getChildren()) traverse(child, [...parents, node]);
  };
  traverse(root, []);
};

/** @throws {ZeltRouteConfigurationError} */
export const collectControllers = (root: HttpStaticCapabilities): readonly ControllerClass[] => {
  const controllers: ControllerClass[] = [];
  walk(root, (node) => controllers.push(...node.getControllers()));
  return controllers;
};

const excluding = (skip: readonly MiddlewareIdentifier[]) => (input: MiddlewareInput) =>
  !skip.includes(input) && (typeof input === 'function' || !skip.includes(input.middleware));

/** @throws {ZeltRouteConfigurationError | ZeltDecoratorUsageError} */
export const resolveRoutes = (root: HttpStaticCapabilities): readonly ResolvedRoute[] => {
  const routes: ResolvedRoute[] = [];
  const registered = new Set<string>();
  walk(root, (node, parents) => {
    const modules = [...parents, node];
    const prefix = modules.reduce((path, m) => joinPath(path, m.path), '/');
    for (const controller of node.getControllers()) {
      const { basePath } = requireController(controller);
      const classSkip = getControllerSkipMiddlewareMetadata(controller);
      const classInputs = getControllerMiddlewareMetadata(controller)?.flat() ?? [];
      const skips = getSkipMiddlewareMetadata(controller);
      const inputs = getMethodMiddlewareMetadata(controller);
      for (const route of getRouteMetadata(controller)) {
        const fullPath = joinPath(joinPath(prefix, basePath), route.path);
        const key = `${route.method} ${fullPath}`;
        if (registered.has(key))
          throw new ZeltRouteConfigurationError({ reason: 'duplicate_route', route: key });
        registered.add(key);
        const methodSkip = skips
          .filter((s) => s.methodName === route.methodName)
          .flatMap((s) => s.skipped);
        const skippedDefaults = [...classSkip, ...methodSkip];
        const keep = excluding(skippedDefaults);
        const scope = (m: HttpStaticCapabilities): RouteScope => ({
          module: m.module,
          path: m.path,
          middlewares: m.getMiddlewares().filter(keep),
          errorHandlers: m.getErrorHandlers(),
        });
        const auth = getAuthorizedMetadata(controller, route.methodName);
        routes.push({
          ...route,
          controller,
          basePath,
          fullPath,
          scopes: [scope(root), ...modules.slice(1).map(scope)],
          skippedDefaults,
          controllerMiddlewares: classInputs.filter(keep),
          methodMiddlewares: inputs
            .filter((m) => m.methodName === route.methodName)
            .flatMap((m) => m.middlewares)
            .filter(excluding(methodSkip)),
          authorization: auth ? { kind: 'authenticated', roles: auth.roles } : { kind: 'none' },
        });
      }
    }
  });
  return routes;
};
