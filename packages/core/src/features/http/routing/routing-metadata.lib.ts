import type { ClassMeta } from '@zeltjs/decorator-metadata';
import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { match, P } from 'ts-pattern';
import type { MiddlewareSkipScope, SkippedMiddlewareSets } from '../middleware';
import { shouldSkipMiddleware } from '../middleware';
import type {
  ErrorHandlerClass,
  MiddlewareIdentifier,
  MiddlewareInput,
} from '../middleware/middleware.types';
import { joinPath } from './path-utils.lib';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ControllerClass = new (...args: never[]) => object;

type ControllerMetadata = {
  readonly basePath: string;
};

type RouteMetadata = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly methodName: string | symbol;
};

// One entry per `@UseMiddleware(...)` application. The outer array preserves
// decorator application order; callers that need one chain should flatten it.
type ControllerMiddlewareSet = readonly MiddlewareInput[];
type ControllerMiddlewareMetadata = readonly ControllerMiddlewareSet[];

type MethodMiddlewareMetadata = {
  readonly methodName: string | symbol;
  readonly middlewares: readonly MiddlewareInput[];
};

type ControllerSkipMiddlewareMetadata = readonly MiddlewareIdentifier[];

type SkipMiddlewareMetadata = {
  readonly methodName: string | symbol;
  readonly skipped: readonly MiddlewareIdentifier[];
};

type AuthorizedMetadata = {
  readonly methodName: string | symbol;
  readonly roles: readonly string[];
};

export type RouteInfo = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly fullPath: string;
  readonly methodName: string;
  readonly middlewares: readonly MiddlewareInput[];
  readonly errorHandlers: readonly ErrorHandlerClass[];
  readonly authorizedRoles?: readonly string[];
};

export type ControllerRouteInfo = {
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

export const getControllerMetadata = (cls: object): ControllerMetadata | undefined => {
  return controllerMetadata(getClassMetadata(cls));
};

const controllerMetadata = (meta: ClassMeta | undefined): ControllerMetadata | undefined => {
  if (!meta) return undefined;
  for (const p of meta.props) {
    const found = match(p)
      .with(controllerPattern, (c): ControllerMetadata => ({ basePath: c.basePath }))
      .otherwise(() => undefined);
    if (found) return found;
  }
  return undefined;
};

export const getRouteMetadata = (cls: object): readonly RouteMetadata[] => {
  return routeMetadata(getClassMetadata(cls));
};

const routeMetadata = (meta: ClassMeta | undefined): readonly RouteMetadata[] => {
  if (!meta) return [];
  const routes: RouteMetadata[] = [];
  const seen = new Set<string>();
  for (const m of meta.methods) {
    for (const p of m.props) {
      const entry = match(p)
        .with(
          routePattern,
          (r): RouteMetadata => ({ method: r.method, path: r.path, methodName: m.name }),
        )
        .otherwise(() => undefined);
      if (!entry) continue;
      const key = `${entry.method}\0${entry.path}\0${String(entry.methodName)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(entry);
    }
  }
  return routes;
};

// Returns one entry per `@UseMiddleware(...)` application on the class, in the
// order they were applied (innermost decorator first, per TC39 evaluation
// order). Callers that need a single flat list should call `.flat()`.
// MiddlewareInput / MiddlewareIdentifier are domain types we can't structurally
// validate at this layer (functions and classes have no runtime tag). Trust
// that core's own decorators wrote the right shape into props.
const toMiddlewareInputs = (arr: readonly unknown[]): readonly MiddlewareInput[] =>
  arr as readonly MiddlewareInput[];
const middlewareSets = (props: readonly object[]): ControllerMiddlewareMetadata =>
  props.flatMap((p) =>
    match(p)
      .with(useMiddlewarePattern, (um) => [toMiddlewareInputs(um.middlewares)])
      .otherwise(() => []),
  );

const skipSets = (props: readonly object[]) =>
  props.flatMap((p) =>
    match(p)
      .with(skipMiddlewarePattern, (sm) => [toMiddlewareInputs(sm.skipped)])
      .otherwise(() => []),
  );

const authorized = (
  props: readonly object[],
  methodName: string | symbol,
): AuthorizedMetadata | undefined => {
  for (const p of props) {
    const entry = match(p)
      .with(authorizedPattern, (a): AuthorizedMetadata => ({ methodName, roles: a.roles }))
      .otherwise(() => undefined);
    if (entry) return entry;
  }
  return undefined;
};

export const getControllerMiddlewareMetadata = (
  cls: object,
): ControllerMiddlewareMetadata | undefined => {
  const sets = middlewareSets(getClassMetadata(cls)?.props ?? []);
  return sets.length > 0 ? sets : undefined;
};

export const getMethodMiddlewareMetadata = (cls: object): readonly MethodMiddlewareMetadata[] =>
  getClassMetadata(cls)?.methods.flatMap(({ name, props }) =>
    middlewareSets(props).map((middlewares) => ({ methodName: name, middlewares })),
  ) ?? [];

export const getControllerSkipMiddlewareMetadata = (
  cls: object,
): ControllerSkipMiddlewareMetadata => skipSets(getClassMetadata(cls)?.props ?? []).flat();

export const getSkipMiddlewareMetadata = (cls: object): readonly SkipMiddlewareMetadata[] =>
  getClassMetadata(cls)?.methods.flatMap(({ name, props }) =>
    skipSets(props).map((skipped) => ({ methodName: name, skipped })),
  ) ?? [];

export const getAuthorizedMetadata = (
  cls: object,
  methodName: string | symbol,
): AuthorizedMetadata | undefined =>
  authorized(
    getClassMetadata(cls)?.methods.find((m) => m.name === methodName)?.props ?? [],
    methodName,
  );

export type RoutePolicy = {
  readonly controllerInputs: readonly MiddlewareInput[];
  readonly methodInputs: readonly MiddlewareInput[];
  readonly authorizedMeta: AuthorizedMetadata | undefined;
  readonly skipped: SkippedMiddlewareSets;
};

export const controllerPolicies = (cls: ControllerClass) =>
  policiesFromMetadata(getClassMetadata(cls));

const policiesFromMetadata = (meta: ClassMeta | undefined) => {
  const controllerInputs = middlewareSets(meta?.props ?? []).flat();
  const classLevel = new Set(skipSets(meta?.props ?? []).flat());
  const methods = new Map(meta?.methods.map(({ name, props }) => [name, props]));
  return (methodName: string | symbol): RoutePolicy => {
    const props = methods.get(methodName) ?? [];
    return {
      controllerInputs,
      methodInputs: middlewareSets(props).flat(),
      authorizedMeta: authorized(props, methodName),
      skipped: { classLevel, methodLevel: new Set(skipSets(props).flat()) },
    };
  };
};

export const appliedMiddlewares = (
  skipped: SkippedMiddlewareSets,
  inputs: readonly MiddlewareInput[],
  scope: MiddlewareSkipScope = 'default',
) => inputs.filter((input) => !shouldSkipMiddleware(skipped, input, scope));

const routePolicies = ({
  controllerInputs,
  methodInputs,
  authorizedMeta,
  skipped,
}: RoutePolicy) => ({
  middlewares: [
    ...appliedMiddlewares(skipped, controllerInputs),
    ...appliedMiddlewares(skipped, methodInputs, 'method'),
  ],
  errorHandlers: [],
  ...(authorizedMeta ? { authorizedRoles: authorizedMeta.roles } : {}),
});

export const collectControllerRouteInfo = (cls: ControllerClass): ControllerRouteInfo => {
  const meta = getClassMetadata(cls);
  const controllerMeta = controllerMetadata(meta);
  const basePath = controllerMeta?.basePath ?? '/';
  const routeMeta = routeMetadata(meta);
  const policyFor = policiesFromMetadata(meta);

  const routes = routeMeta.flatMap((r) =>
    typeof r.methodName === 'string'
      ? [
          {
            method: r.method,
            path: r.path,
            fullPath: joinPath(basePath, r.path),
            methodName: r.methodName,
            ...routePolicies(policyFor(r.methodName)),
          },
        ]
      : [],
  );

  return {
    basePath,
    name: cls.name,
    routes,
  };
};
