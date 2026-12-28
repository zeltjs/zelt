import type { ZeltPlugin } from '@zeltjs/cli';
import type { HttpStaticCapabilities } from '@zeltjs/core';

import type { GenerateOpenApiOptions } from './generate-openapi.lib';
import { generateOpenApi } from './generate-openapi.lib';

import { schemaResolverFor } from './resolve-schema.lib';

type HttpStaticApp = {
  readonly http: HttpStaticCapabilities;
};

export type OpenApiPluginOptions = Omit<GenerateOpenApiOptions, 'distDir'> & {
  readonly outDir?: string;
};

/** @throws {ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError | Error} */
export const openapiPlugin = (options: OpenApiPluginOptions = {}): ZeltPlugin<HttpStaticApp> => ({
  name: 'openapi',
  async preBuild(ctx) {
    const app = await ctx.loadStaticApp();
    const { outDir, ...settings } = options;
    await generateOpenApi(app.http, {
      ...settings,
      schemaResolver: settings.schemaResolver ?? schemaResolverFor(ctx.loadModule),
      distDir: outDir ?? './dist',
    });
  },
});
