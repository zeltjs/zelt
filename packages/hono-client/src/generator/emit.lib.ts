import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { ControllerWithSource, RouteWithSources } from './controller-sources.lib';

import type { ControllerRouteInfo } from './generator.types';

const stripTsExtension = (p: string): string => p.replace(/\.tsx?$/, '');

const toFilePath = (p: string): string => (p.startsWith('file://') ? fileURLToPath(p) : p);

const toPosixPath = (p: string): string => p.replaceAll('\\', '/');

export const toRelativeImport = (distDir: string, modulePath: string): string => {
  const filePath = toFilePath(modulePath);
  const rel = toPosixPath(stripTsExtension(relative(distDir, filePath)));
  return rel.startsWith('.') ? rel : `./${rel}`;
};

const renderImport = (distDir: string, c: ControllerWithSource): string => {
  const binding = c.source.exportName === c.name ? c.name : `${c.source.exportName} as ${c.name}`;
  return `import type { ${binding} } from '${toRelativeImport(distDir, c.source.filePath)}';`;
};

const renderRouteLine = (c: ControllerRouteInfo, r: RouteWithSources, distDir: string): string => {
  const responses = r.responseSources
    ?.map(({ source, name, method }) => {
      const label = JSON.stringify(`${name}.${method}`);
      if (!source) return `HandlerResponse<${label}>`;
      const path = JSON.stringify(toRelativeImport(distDir, source.filePath));
      return `HandlerResponse<${label}, import(${path}).${source.exportName}['${method}']>`;
    })
    .join(' | ');
  const auth = r.authorizedRoles
    ? r.authorizedRoles.length
      ? ", 'roles'"
      : ", 'authenticated'"
    : '';
  const extra = responses || auth ? `, ${responses || 'never'}${auth}` : '';
  return `  Route<'${r.method}', '${r.fullPath}', typeof ${c.name}.prototype.${r.methodName}${extra}>,`;
};

type EmitContext = {
  readonly controllers: readonly ControllerWithSource[];
  readonly distDir: string;
};

export const emitAppType = (ctx: EmitContext): string => {
  const controllersWithSource = ctx.controllers;

  // A controller mounted at several paths has several entries but needs one import.
  const imported = new Map(controllersWithSource.map((c) => [c.controller, c]));
  const imports = [...imported.values()].map((c) => renderImport(ctx.distDir, c)).join('\n');
  const routes = controllersWithSource.flatMap((c) =>
    c.routes.map((r) => renderRouteLine(c, r, ctx.distDir)),
  );

  return [
    '// THIS FILE IS GENERATED. DO NOT EDIT.',
    "import type { Route, BuildAppType } from '@zeltjs/hono-client';",
    ...(controllersWithSource.some((c) => c.routes.some((r) => r.responseSources?.length))
      ? ["import type { HandlerResponse } from '@zeltjs/hono-client';"]
      : []),
    imports,
    '',
    'export type AppType = BuildAppType<[',
    ...routes,
    ']>;',
    '',
  ].join('\n');
};
