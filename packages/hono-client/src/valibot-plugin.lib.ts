import type { ZeltPlugin } from '@zeltjs/cli';
import { inspectRequestSchemas, prepareBuildTsconfig, writeGeneratedTypeScript } from '@zeltjs/cli';
import type { HttpStaticCapabilities } from '@zeltjs/core';
import { ZeltPluginConfigurationError } from '@zeltjs/core';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import { emitValidators } from './valibot-validators.lib';

export type ValibotPluginOptions = {
  readonly output: string;
  readonly tsconfig?: string;
};

const invalid = (details: string) =>
  new ZeltPluginConfigurationError({ pluginName: 'valibot', reason: 'invalid_app', details });

/** @throws {ZeltPluginConfigurationError | UnsupportedTypeScriptVersionError} */
export const valibotPlugin = (
  options: ValibotPluginOptions,
): ZeltPlugin<{ readonly http: HttpStaticCapabilities }> => ({
  name: 'valibot',
  async preBuild(ctx) {
    const app = await ctx.loadStaticApp();
    const tsconfig = prepareBuildTsconfig(ctx, options.tsconfig);
    const cached = await getOrCreateProgram(tsconfig);
    if (cached.isErr()) throw invalid(cached.error.message);
    const { ts, program } = cached.value;
    const schemas: import('typescript').Expression[] = [];
    for (const { controller, routes } of app.http.getMetadata().controllers) {
      const metadata = await getTypeMetadata(controller, { tsconfig });
      if (metadata.isErr()) throw invalid(metadata.error.message);
      for (const route of routes) {
        const method = metadata.value.methods.find((m) => m.name === route.methodName);
        if (!method) throw invalid(`Cannot locate method ${route.methodName}`);
        const requests = inspectRequestSchemas(program, ts, method.params);
        schemas.push(...requests.map((request) => request.expression));
      }
    }
    const output = emitValidators(cached.value, schemas);
    if (!output.ok) throw invalid(output.error);
    await writeGeneratedTypeScript(ctx, options.output, output.value);
  },
});
