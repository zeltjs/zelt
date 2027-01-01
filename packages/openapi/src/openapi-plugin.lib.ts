import type { ZeltPlugin } from '@zeltjs/cli';
import type { HttpModuleRef } from '@zeltjs/core';

import type { GenerateOpenApiOptions } from './generate-openapi.lib';
import { generateOpenApi } from './generate-openapi.lib';

type HttpStaticApp = {
  readonly http: HttpModuleRef;
};

export type OpenApiPluginOptions = Omit<GenerateOpenApiOptions, 'distDir'> & {
  readonly outDir?: string;
};

const buildGenerateOptions = ({
  outDir,
  ...options
}: OpenApiPluginOptions): GenerateOpenApiOptions => ({
  distDir: outDir ?? './dist',
  ...options,
});

/** @throws {ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError | Error} */
export const openapiPlugin = (options: OpenApiPluginOptions = {}): ZeltPlugin<HttpStaticApp> => ({
  name: 'openapi',
  async preBuild(ctx) {
    const app = await ctx.loadStaticApp();
    const onWarn = options.onWarn ?? ctx.warn;
    await generateOpenApi(app.http, {
      ...(ctx.loadModule && { loadModule: ctx.loadModule }),
      ...buildGenerateOptions(options),
      ...(onWarn && { onWarn }),
    });
  },
});
