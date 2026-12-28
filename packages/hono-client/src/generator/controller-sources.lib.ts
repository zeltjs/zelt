import type { ClassSource, InspectError, SourceContext } from '@zeltjs/decorator-metadata/inspect';
import { getClassSource } from '@zeltjs/decorator-metadata/inspect';

import type { ControllerRouteInfo, HttpMetadata, RouteInfo } from './generator.types';

type ResponseSource = {
  readonly name: string;
  readonly method: 'use' | 'onError';
  readonly source: ClassSource | undefined;
};
export type RouteWithSources = RouteInfo & { readonly responseSources?: readonly ResponseSource[] };
export type ControllerWithSource = Omit<ControllerRouteInfo, 'routes'> & {
  readonly source: ClassSource;
  readonly routes: readonly RouteWithSources[];
};
type ControllerSourceError = {
  kind: 'source_resolution_failed';
  readonly name: string;
  readonly detail: InspectError;
};
type ControllerSourcesResult =
  | { ok: true; readonly value: readonly ControllerWithSource[] }
  | { ok: false; readonly error: ControllerSourceError };

export const describeControllerSourceError = (error: ControllerSourceError): string =>
  `${error.name}: ${error.detail.code}: ${error.detail.message}`;

/** Resolve importable identities before rendering TypeScript. */
export const resolveControllerSources = async (
  ctx: SourceContext & { readonly metadata: HttpMetadata },
): Promise<ControllerSourcesResult> => {
  const sources: ControllerWithSource[] = [];
  const cache = new Map<object, ClassSource | undefined>();
  const resolveResponseSource = async (
    cls: ControllerRouteInfo['controller'],
    method: ResponseSource['method'],
  ): Promise<ResponseSource> => {
    if (!cache.has(cls)) {
      const result = await getClassSource(cls, ctx);
      cache.set(cls, result.isOk() ? result.value : undefined);
    }
    return { name: cls.name, method, source: cache.get(cls) };
  };
  const resolveRouteSources = async (route: RouteInfo) => {
    const responseSources: ResponseSource[] = [];
    for (const input of route.middlewares ?? []) {
      responseSources.push(
        await resolveResponseSource(typeof input === 'function' ? input : input.middleware, 'use'),
      );
    }
    for (const cls of route.errorHandlers ?? []) {
      responseSources.push(await resolveResponseSource(cls, 'onError'));
    }
    return responseSources;
  };
  for (const info of ctx.metadata.controllers) {
    const result = await getClassSource(info.controller, ctx);
    if (result.isErr())
      return {
        ok: false,
        error: { kind: 'source_resolution_failed', name: info.name, detail: result.error },
      };
    const routes: RouteWithSources[] = [];
    for (const route of info.routes) {
      const responseSources = await resolveRouteSources(route);
      routes.push({ ...route, responseSources });
    }
    sources.push({ ...info, routes, source: result.value });
  }
  return { ok: true, value: sources };
};
