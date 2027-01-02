import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ResponsePlan } from '@zeltjs/core/inspect';

import type { ControllerWithSource, SourceBinding } from './controller-sources.lib';

import type { ControllerClass, RouteInfo } from './generator.types';

const stripTsExtension = (p: string): string => p.replace(/\.tsx?$/, '');

const toFilePath = (p: string): string => (p.startsWith('file://') ? fileURLToPath(p) : p);

const toPosixPath = (p: string): string => p.replaceAll('\\', '/');

export const toRelativeImport = (distDir: string, modulePath: string): string => {
  const filePath = toFilePath(modulePath);
  const rel = toPosixPath(stripTsExtension(relative(distDir, filePath)));
  return rel.startsWith('.') ? rel : `./${rel}`;
};

const renderImport = (distDir: string, c: SourceBinding): string => {
  const binding = c.source.exportName === c.name ? c.name : `${c.source.exportName} as ${c.name}`;
  return `import type { ${binding} } from '${c.source.specifier ?? toRelativeImport(distDir, c.source.filePath)}';`;
};

const renderReach = (plan: ResponsePlan) =>
  plan.requestErrors && plan.fallback !== 'controller'
    ? `'${plan.fallback}', true`
    : `'${plan.fallback}'`;

const renderRouteLine = (ctx: EmitContext, c: ControllerWithSource, r: RouteInfo): string => {
  const binding = (cls: ControllerClass) => ctx.dependencies?.get(cls)?.name ?? cls.name;
  const methods = (classes: readonly ControllerClass[], method: string) =>
    '[' +
    classes.map((cls) => `['${cls.name}', typeof ${binding(cls)}.prototype.${method}]`).join(', ') +
    ']';
  const plan = ctx.plans?.get(r);
  const extra =
    plan && (plan.middlewares.length || plan.handlers.length || plan.fallback !== 'controller')
      ? `, ${methods(plan.middlewares, 'use')}, ${methods(plan.handlers, 'onError')}, ${renderReach(plan)}`
      : '';
  return `  Route<'${r.method}', '${r.fullPath}', typeof ${c.name}.prototype.${r.methodName}${extra}>,`;
};

type EmitContext = {
  readonly plans?: ReadonlyMap<RouteInfo, ResponsePlan>;
  readonly dependencies?: ReadonlyMap<ControllerClass, SourceBinding>;
  readonly controllers: readonly ControllerWithSource[];
  readonly distDir: string;
};

export const emitAppType = (ctx: EmitContext): string => {
  const controllersWithSource = ctx.controllers;

  // A controller mounted at several paths has several entries but needs one import.
  const imported = new Map(controllersWithSource.map((c) => [c.controller, c]));
  const imports = [...imported.values(), ...(ctx.dependencies?.values() ?? [])]
    .map((c) => renderImport(ctx.distDir, c))
    .join('\n');
  const routes = controllersWithSource.flatMap((c) =>
    c.routes.map((r) => renderRouteLine(ctx, c, r)),
  );

  return [
    '// THIS FILE IS GENERATED. DO NOT EDIT.',
    "import type { Route, BuildAppType } from '@zeltjs/hono-client';",
    imports,
    '',
    'export type AppType = BuildAppType<[',
    ...routes,
    ']>;',
    '',
  ].join('\n');
};
