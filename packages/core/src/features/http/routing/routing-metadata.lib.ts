import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { match, P } from 'ts-pattern';
import type { SkippedMiddlewareSets } from '../middleware';
import { middlewareIdentity, shouldSkipMiddleware } from '../middleware';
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
  const meta = getClassMetadata(cls);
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
  const meta = getClassMetadata(cls);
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
const toMiddlewareIdentifiers = (arr: readonly unknown[]): readonly MiddlewareIdentifier[] =>
  arr as readonly MiddlewareIdentifier[];

export const getControllerMiddlewareMetadata = (
  cls: object,
): ControllerMiddlewareMetadata | undefined => {
  const meta = getClassMetadata(cls);
  if (!meta) return undefined;
  const sets: ControllerMiddlewareSet[] = [];
  for (const p of meta.props) {
    const set = match(p)
      .with(useMiddlewarePattern, (um) => toMiddlewareInputs(um.middlewares))
      .otherwise(() => undefined);
    if (set) sets.push(set);
  }
  return sets.length > 0 ? sets : undefined;
};

export const getMethodMiddlewareMetadata = (cls: object): readonly MethodMiddlewareMetadata[] => {
  const meta = getClassMetadata(cls);
  if (!meta) return [];
  const result: MethodMiddlewareMetadata[] = [];
  for (const m of meta.methods) {
    for (const p of m.props) {
      const entry = match(p)
        .with(
          useMiddlewarePattern,
          (um): MethodMiddlewareMetadata => ({
            methodName: m.name,
            middlewares: toMiddlewareInputs(um.middlewares),
          }),
        )
        .otherwise(() => undefined);
      if (entry) result.push(entry);
    }
  }
  return result;
};

export const getControllerSkipMiddlewareMetadata = (
  cls: object,
): ControllerSkipMiddlewareMetadata => {
  const meta = getClassMetadata(cls);
  if (!meta) return [];
  const skipped: MiddlewareIdentifier[] = [];
  for (const p of meta.props) {
    const entry = match(p)
      .with(skipMiddlewarePattern, (sm) => toMiddlewareIdentifiers(sm.skipped))
      .otherwise(() => undefined);
    if (entry) skipped.push(...entry);
  }
  return skipped;
};

export const getSkipMiddlewareMetadata = (cls: object): readonly SkipMiddlewareMetadata[] => {
  const meta = getClassMetadata(cls);
  if (!meta) return [];
  const result: SkipMiddlewareMetadata[] = [];
  for (const m of meta.methods) {
    for (const p of m.props) {
      const entry = match(p)
        .with(
          skipMiddlewarePattern,
          (sm): SkipMiddlewareMetadata => ({
            methodName: m.name,
            skipped: toMiddlewareIdentifiers(sm.skipped),
          }),
        )
        .otherwise(() => undefined);
      if (entry) result.push(entry);
    }
  }
  return result;
};

export const getAuthorizedMetadata = (
  cls: object,
  methodName: string | symbol,
): AuthorizedMetadata | undefined => {
  const meta = getClassMetadata(cls);
  if (!meta) return undefined;
  for (const m of meta.methods) {
    if (m.name !== methodName) continue;
    for (const p of m.props) {
      const entry = match(p)
        .with(authorizedPattern, (a): AuthorizedMetadata => ({ methodName, roles: a.roles }))
        .otherwise(() => undefined);
      if (entry) return entry;
    }
  }
  return undefined;
};

export const collectSkippedMiddlewares = (
  controllerClass: ControllerClass,
  methodName: string | symbol,
): SkippedMiddlewareSets => ({
  classLevel: new Set(getControllerSkipMiddlewareMetadata(controllerClass)),
  methodLevel: new Set(
    getSkipMiddlewareMetadata(controllerClass)
      .filter((m) => m.methodName === methodName)
      .flatMap((m) => m.skipped),
  ),
});

export const routeMiddlewareInputs = (
  controllerClass: ControllerClass,
  methodName: string | symbol,
) => {
  const controllerMeta = getControllerMiddlewareMetadata(controllerClass);
  const methodMetas = getMethodMiddlewareMetadata(controllerClass).filter(
    (m) => m.methodName === methodName,
  );
  const authorizedMeta = getAuthorizedMetadata(controllerClass, methodName);

  const controllerInputs: MiddlewareInput[] = [...(controllerMeta?.flat() ?? [])];
  const methodInputs: MiddlewareInput[] = methodMetas.flatMap((m) => m.middlewares);

  return { controllerInputs, methodInputs, authorizedMeta };
};

export const appliedMiddlewares = (
  cls: ControllerClass,
  methodName: string,
  inputs: readonly MiddlewareInput[],
  scope: 'method' | 'default' = 'default',
) => {
  const skipped = collectSkippedMiddlewares(cls, methodName);
  return inputs.filter((input) => !shouldSkipMiddleware(skipped, middlewareIdentity(input), scope));
};

const routePolicies = (cls: ControllerClass, methodName: string) => {
  const { controllerInputs, methodInputs, authorizedMeta } = routeMiddlewareInputs(cls, methodName);
  return {
    middlewares: [
      ...appliedMiddlewares(cls, methodName, controllerInputs),
      ...appliedMiddlewares(cls, methodName, methodInputs, 'method'),
    ],
    errorHandlers: [],
    ...(authorizedMeta ? { authorizedRoles: authorizedMeta.roles } : {}),
  };
};

export const collectControllerRouteInfo = (cls: ControllerClass): ControllerRouteInfo => {
  const controllerMeta = getControllerMetadata(cls);
  const basePath = controllerMeta?.basePath ?? '/';
  const routeMeta = getRouteMetadata(cls);

  const routes = routeMeta.flatMap((r) =>
    typeof r.methodName === 'string'
      ? [
          {
            method: r.method,
            path: r.path,
            fullPath: joinPath(basePath, r.path),
            methodName: r.methodName,
            ...routePolicies(cls, r.methodName),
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

export const getRouteResponseSources = (
  route: Partial<Pick<RouteInfo, 'middlewares' | 'errorHandlers'>>,
) => [
  ...(route.middlewares ?? []).map((input) => ({
    cls: typeof input === 'function' ? input : input.middleware,
    method: 'use' as const,
  })),
  ...(route.errorHandlers ?? []).map((cls) => ({ cls, method: 'onError' as const })),
];
