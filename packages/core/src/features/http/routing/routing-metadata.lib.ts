import type { MethodMeta } from '@zeltjs/decorator-metadata';
import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { match, P } from 'ts-pattern';
import { ZeltDecoratorUsageError } from '../../../kernel';
import type { MiddlewareSkipScope, SkippedMiddlewareSets } from '../middleware';
import { shouldSkipMiddleware } from '../middleware';
import type { ErrorHandlerClass, MiddlewareInput } from '../middleware/middleware.types';
import { joinPath } from './path-utils.lib';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ControllerClass = new (...args: never[]) => object;

type ControllerMetadata = {
  readonly basePath: string;
};

export type RouteDefinition<Name extends string | symbol = string | symbol> = {
  readonly skipped: SkippedMiddlewareSets;
  readonly methodName: Name;
  readonly method: HttpMethod;
  readonly path: string;
  readonly fullPath: string;
  readonly middlewares: readonly MiddlewareInput[];
  readonly errorHandlers: readonly ErrorHandlerClass[];
  readonly authorizedRoles?: readonly string[];
};

export type RouteInfo = RouteDefinition<string>;

export type ControllerDefinition = {
  readonly controller: ControllerClass;
  readonly basePath: string;
  readonly routes: readonly RouteDefinition[];
};

export type ControllerRouteInfo = {
  // Code generators require string names, but mounting must include symbol endpoints too.
  readonly symbolRoutes?: readonly RouteDefinition<symbol>[];
  readonly basePath: string;
  readonly name: string;
  readonly routes: readonly RouteInfo[];
};

const controllerPattern = {
  decorator: 'Controller' as const,
  basePath: P.string,
};

const useMiddlewarePattern = {
  decorator: 'UseMiddleware' as const,
  middlewares: /* @__PURE__ */ P.array(),
};

const routePattern = {
  decorator: 'Route' as const,
  method: /* @__PURE__ */ P.union(
    'GET' as const,
    'POST' as const,
    'PUT' as const,
    'PATCH' as const,
    'DELETE' as const,
  ),
  path: P.string,
};

const skipMiddlewarePattern = {
  decorator: 'SkipMiddleware' as const,
  skipped: /* @__PURE__ */ P.array(),
};

const authorizedPattern = {
  decorator: 'Authorized' as const,
  roles: /* @__PURE__ */ P.array(P.string),
};

// MiddlewareInput / MiddlewareIdentifier are domain types we can't structurally
// validate at this layer (functions and classes have no runtime tag). Trust
// that core's own decorators wrote the right shape into props.
const toMiddlewareInputs = (arr: readonly unknown[]): readonly MiddlewareInput[] =>
  arr as readonly MiddlewareInput[];

const readDecorators = (props: readonly object[]) => {
  const endpoints = new Map<string, { method: HttpMethod; path: string }>();
  const middlewares: MiddlewareInput[] = [];
  const skipped = new Set<MiddlewareInput>();
  let authorizedRoles: readonly string[] | undefined;
  let controller: ControllerMetadata | undefined;
  for (const prop of props) {
    match(prop)
      .with(controllerPattern, ({ basePath }) => {
        controller ??= { basePath };
      })
      .with(routePattern, ({ method, path }) => {
        endpoints.set(`${method} ${path}`, { method, path });
      })
      .with(authorizedPattern, ({ roles }) => {
        authorizedRoles ??= roles;
      })
      .with(useMiddlewarePattern, (entry) => {
        middlewares.push(...toMiddlewareInputs(entry.middlewares));
      })
      .with(skipMiddlewarePattern, (entry) => {
        for (const input of toMiddlewareInputs(entry.skipped)) skipped.add(input);
      })
      .otherwise(() => undefined);
  }
  return { controller, endpoints, authorizedRoles, middlewares, skipped };
};

export const getControllerMetadata = (cls: object): ControllerMetadata | undefined =>
  readDecorators(getClassMetadata(cls)?.props ?? []).controller;

export const appliedMiddlewares = (
  skipped: SkippedMiddlewareSets,
  inputs: readonly MiddlewareInput[],
  scope: MiddlewareSkipScope = 'default',
) => inputs.filter((input) => !shouldSkipMiddleware(skipped, input, scope));

const memberRoutes = (
  { name, props, isStatic }: MethodMeta,
  basePath: string,
  declaration: ReturnType<typeof readDecorators>,
): RouteDefinition[] => {
  if (isStatic) return [];
  const member = readDecorators(props);
  if (!member.endpoints.size) return [];
  const skipped = { classLevel: declaration.skipped, methodLevel: member.skipped };
  const middlewares = [
    ...appliedMiddlewares(skipped, declaration.middlewares),
    ...appliedMiddlewares(skipped, member.middlewares, 'method'),
  ];
  const { endpoints, authorizedRoles } = member;
  return Array.from(endpoints.values(), ({ method, path }) => ({
    method,
    path,
    methodName: name,
    fullPath: joinPath(basePath, path),
    skipped,
    middlewares,
    errorHandlers: [],
    ...(authorizedRoles ? { authorizedRoles } : {}),
  }));
};

/** @throws {ZeltDecoratorUsageError} */
export const collectController = (controller: ControllerClass): ControllerDefinition => {
  const meta = getClassMetadata(controller);
  const declaration = readDecorators(meta?.props ?? []);
  if (!declaration.controller || !meta) {
    throw new ZeltDecoratorUsageError({
      decoratorName: 'Controller',
      reason: 'missing_decorator',
      targetName: controller.name,
    });
  }
  const { basePath } = declaration.controller;
  const routes = meta.methods.flatMap((member) => memberRoutes(member, basePath, declaration));
  return { controller, basePath, routes };
};
