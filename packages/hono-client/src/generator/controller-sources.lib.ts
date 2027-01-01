import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ResponsePlan, UnknownResponseSummary } from '@zeltjs/core/inspect';
import {
  createResponseInspector,
  createResponsePlanner,
  summarizeUnknownResponses,
} from '@zeltjs/core/inspect';
import type { ClassSource, InspectError, SourceContext } from '@zeltjs/decorator-metadata/inspect';
import { getClassImport, getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';

import type {
  ControllerClass,
  ControllerRouteInfo,
  HttpMetadata,
  RouteInfo,
} from './generator.types';

export type SourceBinding = {
  readonly name: string;
  readonly source: ClassSource & { readonly specifier?: string };
};
export type ControllerWithSource = ControllerRouteInfo & SourceBinding;
type ControllerSourceError =
  | { kind: 'response_plan_failed'; message: string }
  | { kind: 'unknown_response'; message: string }
  | {
      kind: 'source_resolution_failed';
      readonly name: string;
      readonly detail: InspectError;
    };
type ControllerSourcesResult =
  | {
      ok: true;
      readonly value: {
        readonly controllers: readonly ControllerWithSource[];
        readonly plans: ReadonlyMap<RouteInfo, ResponsePlan>;
        readonly dependencies: ReadonlyMap<ControllerClass, SourceBinding>;
      };
    }
  | { ok: false; readonly error: ControllerSourceError };

export const describeControllerSourceError = (error: ControllerSourceError): string =>
  error.kind === 'response_plan_failed' || error.kind === 'unknown_response'
    ? error.message
    : `${error.name}: ${error.detail.code}: ${error.detail.message}`;

type Context = SourceContext & {
  readonly metadata: HttpMetadata;
  readonly distDir?: string;
  readonly tsconfig?: string;
  readonly projectRoot?: string;
  readonly strict?: boolean;
  readonly onWarn?: (message: string) => void;
};

const formatClientWarnings = (
  controllerName: string,
  route: RouteInfo,
  summary: UnknownResponseSummary,
): string[] => {
  const prefix = `[hono-client] WARN: ${route.method} ${route.fullPath} (${controllerName}.${route.methodName})`;
  const warnings: string[] = [];
  if (summary.opaqueSources.length) {
    warnings.push(
      `${prefix}: Unknown response from ${summary.opaqueSources.join(', ')}; inspect UnknownResponses<AppType> or pass strict: true to fail on unknown responses.`,
    );
  }
  if (summary.unknownBodies.length) {
    const details = summary.unknownBodies
      .map((item) => `${item.status} from ${item.source}`)
      .join(', ');
    warnings.push(
      `${prefix}: Unknown response body (${details}); inspect UnknownResponses<AppType> or pass strict: true to fail on unknown responses.`,
    );
  }
  return warnings;
};

const shouldLoadProgram = (
  ctx: Context,
  routes: readonly RouteInfo[],
  tsconfigPath: string,
): boolean => {
  if (ctx.strict || routes.some((route) => route.sources?.errorHandlers.length)) return true;
  const hasResolved = routes.some((route) => route.resolved);
  const wantsInspection = ctx.tsconfig !== undefined || ctx.onWarn !== undefined;
  return hasResolved && wantsInspection && existsSync(tsconfigPath);
};

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const loadProgramIfNeeded = async (ctx: Context, routes: readonly RouteInfo[]) => {
  const tsconfigPath = resolve(ctx.projectRoot ?? '.', ctx.tsconfig ?? 'tsconfig.json');
  if (!shouldLoadProgram(ctx, routes, tsconfigPath)) {
    return { ok: true as const, plan: createResponsePlanner(), inspect: undefined };
  }
  try {
    const cached = await getOrCreateProgram(tsconfigPath);
    if (cached.isErr()) return { ok: false as const, message: cached.error.message };
    const inspect = routes.some((route) => route.resolved)
      ? createResponseInspector(cached.value, ctx)
      : undefined;
    return { ok: true as const, plan: createResponsePlanner(cached.value, ctx), inspect };
  } catch (cause) {
    return { ok: false as const, message: errorMessage(cause) };
  }
};

type PlanOutcome =
  | { ok: true; readonly plans: ReadonlyMap<RouteInfo, ResponsePlan> }
  | { ok: false; readonly error: ControllerSourceError };

const reportUnknownResponses = (
  ctx: Context,
  controllerName: string,
  route: RouteInfo,
  summary: UnknownResponseSummary,
): ControllerSourceError | undefined => {
  if (!summary.allSources.length) return undefined;
  if (ctx.strict) {
    return {
      kind: 'unknown_response',
      message: `${route.method} ${route.fullPath} (${controllerName}.${route.methodName}): Unknown response from ${summary.allSources.join(', ')}`,
    };
  }
  if (ctx.onWarn) {
    for (const warning of formatClientWarnings(controllerName, route, summary)) ctx.onWarn(warning);
  }
  return undefined;
};

const checkRouteUnknownResponses = async (
  ctx: Context,
  inspect: ReturnType<typeof createResponseInspector>,
  controllerName: string,
  route: RouteInfo,
): Promise<ControllerSourceError | undefined> => {
  if (!route.resolved) return undefined;
  const inspected = await inspect(route.resolved);
  if (!inspected.ok) {
    return ctx.strict
      ? {
          kind: 'response_plan_failed',
          message: `${route.method} ${route.fullPath}: ${inspected.message}`,
        }
      : undefined;
  }
  return reportUnknownResponses(
    ctx,
    controllerName,
    route,
    summarizeUnknownResponses(inspected.value),
  );
};

type LoadedPlanner = Extract<Awaited<ReturnType<typeof loadProgramIfNeeded>>, { ok: true }>;

const planRoute = async (
  ctx: Context,
  loaded: LoadedPlanner,
  plans: Map<RouteInfo, ResponsePlan>,
  controllerName: string,
  route: RouteInfo,
): Promise<ControllerSourceError | undefined> => {
  if (ctx.strict && !route.resolved) {
    return {
      kind: 'response_plan_failed',
      message: `${route.method} ${route.fullPath}: strict mode requires resolved route metadata from generateFromApp()`,
    };
  }
  if (route.sources) {
    const result = await loaded.plan(route.sources);
    if (!result.ok) {
      return {
        kind: 'response_plan_failed',
        message: `${route.method} ${route.fullPath}: ${result.message}`,
      };
    }
    plans.set(route, result.value);
  }
  if (!loaded.inspect) return undefined;
  return checkRouteUnknownResponses(ctx, loaded.inspect, controllerName, route);
};

const planResponses = async (ctx: Context): Promise<PlanOutcome> => {
  const plans = new Map<RouteInfo, ResponsePlan>();
  const routes = ctx.metadata.controllers.flatMap((c) => c.routes);
  const loaded = await loadProgramIfNeeded(ctx, routes);
  if (!loaded.ok)
    return { ok: false, error: { kind: 'response_plan_failed', message: loaded.message } };
  for (const controller of ctx.metadata.controllers) {
    for (const route of controller.routes) {
      const error = await planRoute(ctx, loaded, plans, controller.name, route);
      if (error) return { ok: false, error };
    }
  }
  return { ok: true, plans };
};

const responseClasses = (plans: ReadonlyMap<RouteInfo, ResponsePlan>) =>
  new Set([...plans.values()].flatMap((plan) => [...plan.middlewares, ...plan.handlers]));

const bindingName = (original: string, names: Set<string>) => {
  const base = original === 'default' || !original ? 'Dependency' : original;
  let name = base;
  for (let i = 2; names.has(name); i++) name = `${base}_${i}`;
  names.add(name);
  return name;
};

/** Resolve importable identities before rendering TypeScript. */
export const resolveControllerSources = async (ctx: Context): Promise<ControllerSourcesResult> => {
  const resultPlan = await planResponses(ctx);
  if (!resultPlan.ok) return { ok: false, error: resultPlan.error };
  const { plans } = resultPlan;
  const sources: ControllerWithSource[] = [];
  const dependencies = new Map<ControllerClass, SourceBinding>();
  const names = new Set([
    'Route',
    'BuildAppType',
    'AppType',
    ...ctx.metadata.controllers.map((c) => c.name),
  ]);
  const importContext: SourceContext = {
    ...ctx,
    ...(ctx.distDir ? { resolveFrom: ctx.distDir } : {}),
  };
  for (const cls of responseClasses(plans)) {
    const source = await getClassImport(cls, importContext);
    if (source.isErr())
      return {
        ok: false,
        error: { kind: 'source_resolution_failed', name: cls.name, detail: source.error },
      };

    dependencies.set(cls, {
      name: bindingName(cls.name, names),
      source: source.value,
    });
  }
  for (const info of ctx.metadata.controllers) {
    const result = await getClassImport(info.controller, importContext);
    if (result.isErr())
      return {
        ok: false,
        error: { kind: 'source_resolution_failed', name: info.name, detail: result.error },
      };
    sources.push({
      ...info,
      source: result.value,
    });
  }
  return { ok: true, value: { controllers: sources, plans, dependencies } };
};
