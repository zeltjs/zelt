import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import type { ZeltPlugin } from '@zeltjs/cli';
import type { HttpModuleRef } from '@zeltjs/core';
import type { GenerateOptions } from './generator';
import { GeneratorService } from './generator';

type HttpStaticApp = {
  readonly http: HttpModuleRef;
};

type HonoClientPluginBaseOptions = {
  readonly outDir?: string;
  readonly output?: string;
  /** Generate only the controllers of this http module. Defaults to every controller in the app. */
  readonly module?: HttpModuleRef;
  readonly strict?: boolean;
  readonly onWarn?: (message: string) => void;
};

export type HonoClientPluginOptions = HonoClientPluginBaseOptions &
  (
    | {
        portable?: false;
        readonly tsconfig?: string;
        readonly allowExternalImports?: never;
      }
    | {
        portable: true;
        readonly tsconfig?: string;
        /** Additional external packages allowed in portable output (e.g. `['valibot']`). `hono` is always allowed. */
        readonly allowExternalImports?: readonly string[];
      }
  );

const sharedGenerateOptions = (
  options: HonoClientPluginOptions,
  ctx: {
    readonly loadModule?: (filePath: string) => Promise<unknown>;
    readonly warn?: (message: string) => void;
  },
) => {
  const onWarn = options.onWarn ?? ctx.warn;
  return {
    ...(ctx.loadModule ? { loadModule: ctx.loadModule } : {}),
    ...(options.strict !== undefined ? { strict: options.strict } : {}),
    ...(onWarn ? { onWarn } : {}),
  };
};

const buildGenerateOptions = (
  options: HonoClientPluginOptions,
  ctx: {
    readonly cwd: string;
    readonly distDir: string;
    readonly loadModule?: (filePath: string) => Promise<unknown>;
    readonly warn?: (message: string) => void;
  },
): GenerateOptions => {
  const shared = sharedGenerateOptions(options, ctx);
  if (!options.portable)
    return {
      distDir: ctx.distDir,
      tsconfig: resolve(ctx.cwd, options.tsconfig ?? 'tsconfig.json'),
      ...shared,
    };
  return {
    distDir: ctx.distDir,
    portable: true,
    projectRoot: ctx.cwd,
    tsconfig: options.tsconfig ?? 'tsconfig.json',
    ...(options.allowExternalImports ? { allowExternalImports: options.allowExternalImports } : {}),
    ...shared,
  };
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

    const content = await generator.generateFromApp(
      app.http,
      buildGenerateOptions(options, { ...ctx, distDir: resolvedDistDir }),
      options.module,
    );

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, content, 'utf-8');
  },
});
