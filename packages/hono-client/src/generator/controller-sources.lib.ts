import type { ClassSource, InspectError, SourceContext } from '@zeltjs/decorator-metadata/inspect';
import { getClassSource, packageFromPath } from '@zeltjs/decorator-metadata/inspect';

import type { ControllerClass, ControllerRouteInfo, HttpMetadata } from './generator.types';

export type SourceBinding = {
  readonly name: string;
  readonly source: ClassSource;
  readonly packageName?: string;
};
export type ControllerWithSource = ControllerRouteInfo & SourceBinding;
type ControllerSourceError = {
  kind: 'source_resolution_failed';
  readonly name: string;
  readonly detail: InspectError;
};
type ControllerSourcesResult =
  | {
      ok: true;
      readonly value: {
        readonly controllers: readonly ControllerWithSource[];
        readonly dependencies: ReadonlyMap<ControllerClass, SourceBinding>;
      };
    }
  | { ok: false; readonly error: ControllerSourceError };

export const describeControllerSourceError = (error: ControllerSourceError): string =>
  `${error.name}: ${error.detail.code}: ${error.detail.message}`;

const responseClasses = (metadata: HttpMetadata) =>
  new Set(
    metadata.controllers.flatMap((c) =>
      c.routes.flatMap(({ sources }) =>
        sources ? [...sources.middlewares, ...sources.errorHandlers] : [],
      ),
    ),
  );

const bindingName = (original: string, names: Set<string>) => {
  let name = original;
  for (let i = 2; names.has(name); i++) name = `${original}_${i}`;
  names.add(name);
  return name;
};

/** Resolve importable identities before rendering TypeScript. */
export const resolveControllerSources = async (
  ctx: SourceContext & { readonly metadata: HttpMetadata },
): Promise<ControllerSourcesResult> => {
  const sources: ControllerWithSource[] = [];
  const dependencies = new Map<ControllerClass, SourceBinding>();
  const names = new Set([
    'Route',
    'BuildAppType',
    'AppType',
    ...ctx.metadata.controllers.map((c) => c.name),
  ]);
  for (const cls of responseClasses(ctx.metadata)) {
    const source = await getClassSource(cls, ctx);
    if (source.isErr())
      return {
        ok: false,
        error: { kind: 'source_resolution_failed', name: cls.name, detail: source.error },
      };
    const pkg = packageFromPath(source.value.filePath, ctx);
    dependencies.set(cls, {
      name: bindingName(cls.name, names),
      source: source.value,
      ...(pkg && { packageName: pkg.name }),
    });
  }
  for (const info of ctx.metadata.controllers) {
    const result = await getClassSource(info.controller, ctx);
    if (result.isErr())
      return {
        ok: false,
        error: { kind: 'source_resolution_failed', name: info.name, detail: result.error },
      };
    sources.push({ ...info, source: result.value });
  }
  return { ok: true, value: { controllers: sources, dependencies } };
};
