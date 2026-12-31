import { ZeltDecoratorUsageError, ZeltRouteConfigurationError } from '../../../kernel';
import type { HttpBlueprint, HttpModuleRef } from '../http.types';
import { AuthenticationMiddleware } from '../middleware/auth/authentication.middleware';
import { RoleMiddleware } from '../middleware/auth/role.middleware';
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

type ErrorGroups = readonly RouteScope['errorHandlers'][];

export const routeExecution = (route: ResolvedRoute) => {
  let errorHandlers: ErrorGroups = [];
  const middlewares: { input: MiddlewareInput; errorHandlers: ErrorGroups }[] = [];
  for (const scope of route.scopes) {
    if (scope.errorHandlers.length) errorHandlers = [scope.errorHandlers, ...errorHandlers];
    for (const input of scope.middlewares) middlewares.push({ input, errorHandlers });
  }
  for (const input of [...route.controllerMiddlewares, ...route.methodMiddlewares]) {
    middlewares.push({ input, errorHandlers });
  }
  return { middlewares, errorHandlers };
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

type Mount = { readonly module: HttpModuleRef; readonly declaration: HttpBlueprint };

/** @throws {ZeltRouteConfigurationError} */
const walk = (
  root: HttpModuleRef,
  visit: (node: HttpBlueprint, mounts: readonly [Mount, ...Mount[]]) => void,
) => {
  /** @throws {ZeltRouteConfigurationError} */
  const traverse = (node: HttpBlueprint, mounts: readonly [Mount, ...Mount[]]) => {
    visit(node, mounts);
    for (const child of node.getChildren()) {
      const ancestor = mounts.find((parent) => parent.module === child);
      if (ancestor)
        throw new ZeltRouteConfigurationError({
          reason: 'module_cycle',
          route: ancestor.declaration.path,
        });
      const declaration = child.blueprint();
      traverse(declaration, [...mounts, { module: child, declaration }]);
    }
  };
  const declaration = root.blueprint();
  traverse(declaration, [{ module: root, declaration }]);
};

/** @throws {ZeltRouteConfigurationError} */
export const collectControllers = (root: HttpModuleRef): readonly ControllerClass[] => {
  const controllers: ControllerClass[] = [];
  walk(root, (declaration) => controllers.push(...declaration.getControllers()));
  return controllers;
};

const routeScope =
  (keep: (input: MiddlewareInput) => boolean) =>
  ({ module, declaration: m }: Mount): RouteScope => ({
    module,
    path: m.path,
    middlewares: m.getMiddlewares().filter(keep),
    errorHandlers: m.getErrorHandlers(),
  });

const authorizationInputs = (auth: ReturnType<typeof getAuthorizedMetadata>) =>
  auth ? [auth.roles.length ? RoleMiddleware.with(auth.roles) : AuthenticationMiddleware] : [];

const excluding = (skip: readonly MiddlewareIdentifier[]) => (input: MiddlewareInput) =>
  !skip.includes(input) && (typeof input === 'function' || !skip.includes(input.middleware));

/** @throws {ZeltRouteConfigurationError | ZeltDecoratorUsageError} */
export const resolveRoutes = (root: HttpModuleRef): readonly ResolvedRoute[] => {
  const routes: ResolvedRoute[] = [];
  const registered = new Set<string>();
  walk(root, (node, modules) => {
    const prefix = modules.reduce((path, m) => joinPath(path, m.declaration.path), '/');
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
        const scope = routeScope(keep);
        const auth = getAuthorizedMetadata(controller, route.methodName);
        routes.push({
          ...route,
          controller,
          basePath,
          fullPath,
          scopes: [scope(modules[0]), ...modules.slice(1).map(scope)],
          skippedDefaults,
          controllerMiddlewares: classInputs.filter(keep),
          methodMiddlewares: [
            ...inputs
              .filter((m) => m.methodName === route.methodName)
              .flatMap((m) => m.middlewares)
              .filter(excluding(methodSkip)),
            ...authorizationInputs(auth),
          ],
          authorization: auth ? { kind: 'authenticated', roles: auth.roles } : { kind: 'none' },
        });
      }
    }
  });
  return routes;
};
