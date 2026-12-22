import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { ZeltPlugin } from '@zeltjs/cli';
import type {
  HttpMetadata,
  HttpMountableFeatureModule,
  HttpStaticCapabilities,
} from '@zeltjs/core';
import { ZeltPluginConfigurationError } from '@zeltjs/core';
import type { GenerateOptions } from './generator';
import { GeneratorService } from './generator';
import { selectModuleControllers } from './module-selection.lib';

type HttpStaticApp = {
  readonly http: HttpStaticCapabilities;
};

type HonoClientPluginBaseOptions = {
  readonly outDir?: string;
  readonly output?: string;
  /** Generate only the controllers of this http module. Defaults to every controller in the app. */
  readonly module?: Pick<HttpMountableFeatureModule, 'blueprint'>;
};

export type HonoClientPluginOptions = HonoClientPluginBaseOptions &
  (
    | {
        portable?: false;
        readonly tsconfig?: never;
        readonly allowExternalImports?: never;
      }
    | {
        portable: true;
        readonly tsconfig?: string;
        /** Additional external packages allowed in portable output (e.g. `['valibot']`). `hono` is always allowed. */
        readonly allowExternalImports?: readonly string[];
      }
  );

const buildGenerateOptions = (
  options: HonoClientPluginOptions,
  ctx: {
    readonly cwd: string;
    readonly distDir: string;
    readonly loadModule?: (filePath: string) => Promise<unknown>;
  },
): GenerateOptions => {
  const loader = ctx.loadModule ? { loadModule: ctx.loadModule } : {};
  if (!options.portable) return { distDir: ctx.distDir, ...loader };
  return {
    distDir: ctx.distDir,
    portable: true,
    projectRoot: ctx.cwd,
    tsconfig: options.tsconfig ?? 'tsconfig.json',
    ...(options.allowExternalImports ? { allowExternalImports: options.allowExternalImports } : {}),
    ...loader,
  };
};

/** @throws {ZeltPluginConfigurationError} */
const selectTarget = (
  metadata: HttpMetadata,
  module: HonoClientPluginOptions['module'],
): HttpMetadata => {
  if (!module) return metadata;
  const result = selectModuleControllers(metadata, module);
  if (result.ok) return result.value;
  throw new ZeltPluginConfigurationError({
    pluginName: 'hono-client',
    reason: 'invalid_app',
    details: 'module has no controllers mounted in app.http',
  });
};

/** @throws {ZeltPluginConfigurationError | ZeltHonoClientGenerationError} */
export const honoClientPlugin = (
  options: HonoClientPluginOptions = {},
): ZeltPlugin<HttpStaticApp> => ({
  name: 'hono-client',
  async preBuild(ctx) {
    const app = await ctx.loadStaticApp();
    const distDir = options.outDir ?? './generated';
    const outputFilename = options.output ?? 'app-type.ts';
    const outputPath = resolve(ctx.cwd, distDir, outputFilename);
    const resolvedDistDir = resolve(ctx.cwd, distDir);
    const generator = new GeneratorService();

    const metadata = selectTarget(app.http.getMetadata(), options.module);
    const content = await generator.generateFromApp(
      { getMetadata: () => metadata },
      buildGenerateOptions(options, { ...ctx, distDir: resolvedDistDir }),
    );

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, content, 'utf-8');
  },
});
