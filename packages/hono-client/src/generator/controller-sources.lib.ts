import { resolve } from 'node:path';
import type { ResponsePlan } from '@zeltjs/core/inspect';
import { createResponsePlanner } from '@zeltjs/core/inspect';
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
  error.kind === 'response_plan_failed'
    ? error.message
    : `${error.name}: ${error.detail.code}: ${error.detail.message}`;

type Context = SourceContext & {
  readonly metadata: HttpMetadata;
  readonly tsconfig?: string;
  readonly projectRoot?: string;
};

const loadPlanner = async (ctx: Context, routes: readonly RouteInfo[]) => {
  if (!routes.some((route) => route.sources?.errorHandlers.length))
    return { ok: true as const, plan: createResponsePlanner() };
  try {
    const cached = await getOrCreateProgram(
      resolve(ctx.projectRoot ?? '.', ctx.tsconfig ?? 'tsconfig.json'),
    );
    if (cached.isErr()) return { ok: false as const, message: cached.error.message };
    return { ok: true as const, plan: createResponsePlanner(cached.value, ctx) };
  } catch (cause) {
    return { ok: false as const, message: cause instanceof Error ? cause.message : String(cause) };
  }
};

const planResponses = async (ctx: Context) => {
  const plans = new Map<RouteInfo, ResponsePlan>();
  const routes = ctx.metadata.controllers.flatMap((c) => c.routes);
  const loaded = await loadPlanner(ctx, routes);
  if (!loaded.ok) return loaded;
  for (const route of routes) {
    if (!route.sources) continue;
    const result = await loaded.plan(route.sources);
    if (!result.ok)
      return {
        ok: false as const,
        message: `${route.method} ${route.fullPath}: ${result.message}`,
      };
    plans.set(route, result.value);
  }
  return { ok: true as const, plans };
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
  if (!resultPlan.ok)
    return { ok: false, error: { kind: 'response_plan_failed', message: resultPlan.message } };
  const { plans } = resultPlan;
  const sources: ControllerWithSource[] = [];
  const dependencies = new Map<ControllerClass, SourceBinding>();
  const names = new Set([
    'Route',
    'BuildAppType',
    'AppType',
    ...ctx.metadata.controllers.map((c) => c.name),
  ]);
  for (const cls of responseClasses(plans)) {
    const source = await getClassImport(cls, ctx);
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
    const result = await getClassImport(info.controller, ctx);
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
