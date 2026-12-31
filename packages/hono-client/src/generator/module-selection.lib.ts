import type { ControllerClass, HttpModuleRef, HttpStaticCapabilities } from '@zeltjs/core';
import { resolveRoutes } from '@zeltjs/core';
import type { HttpMetadata, RouteInfo } from './generator.types';

type ModuleSelectionResult =
  | { ok: true; readonly value: HttpMetadata }
  | {
      ok: false;
      readonly error:
        | { kind: 'module_not_mounted' }
        | { kind: 'symbol_method'; readonly details: string };
    };

const contains = (node: HttpStaticCapabilities, target: HttpModuleRef): boolean =>
  node.module === target || node.getChildren().some((child) => contains(child, target));

/** @throws {ZeltRouteConfigurationError | ZeltDecoratorUsageError} */
export const selectModuleControllers = (
  root: HttpStaticCapabilities,
  module?: HttpModuleRef,
): ModuleSelectionResult => {
  const routes = resolveRoutes(root).filter(
    (route) => !module || route.scopes.some((scope) => scope.module === module),
  );
  if (module && !contains(root, module))
    return { ok: false, error: { kind: 'module_not_mounted' } };
  const controllers = new Map<
    ControllerClass,
    { controller: ControllerClass; name: string; basePath: string; routes: RouteInfo[] }
  >();
  for (const { controller, basePath, method, path, fullPath, methodName } of routes) {
    if (typeof methodName !== 'string')
      return {
        ok: false,
        error: {
          kind: 'symbol_method',
          details: `${method} ${fullPath} uses ${controller.name}[${String(methodName)}]. Use a string method name for client generation.`,
        },
      };
    const info = controllers.get(controller) ?? {
      controller,
      name: controller.name,
      basePath,
      routes: [],
    };
    info.routes.push({ method, path, fullPath, methodName });
    controllers.set(controller, info);
  }
  assignBindingNames(controllers.values());
  return { ok: true, value: { controllers: [...controllers.values()] } };
};

const assignBindingNames = (controllers: Iterable<{ name: string }>) => {
  const bindings = new Set(['Route', 'BuildAppType', 'AppType']);
  for (const info of controllers) {
    const original = info.name;
    for (let suffix = 2; bindings.has(info.name); suffix++) info.name = `${original}_${suffix}`;
    bindings.add(info.name);
  }
};
