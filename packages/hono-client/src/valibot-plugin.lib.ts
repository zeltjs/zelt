import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ZeltPlugin } from '@zeltjs/cli';
import type { HttpStaticCapabilities } from '@zeltjs/core';
import { ZeltPluginConfigurationError } from '@zeltjs/core';
import {
  getClassDeclarationPosition,
  getOrCreateProgram,
} from '@zeltjs/decorator-metadata/inspect';
import { emitValidators, requestSchemas } from './valibot-validators.lib';

export type ValibotPluginOptions = {
  readonly output: string;
  readonly tsconfig?: string;
};

const invalid = (details: string) =>
  new ZeltPluginConfigurationError({ pluginName: 'valibot', reason: 'invalid_app', details });

const locateController = (
  ts: typeof import('typescript'),
  program: import('typescript').Program,
  position: import('@zeltjs/decorator-metadata/inspect').Position,
) => {
  const { sourceFile, line, column } = position;
  const file = program.getSourceFile(sourceFile);
  const offset = file?.getPositionOfLineAndCharacter(line - 1, column - 1);
  const declaration = file?.statements
    .filter(ts.isClassDeclaration)
    .find((node) => offset !== undefined && node.getStart() <= offset && node.end > offset);
  return declaration;
};

/** @throws {ZeltPluginConfigurationError} */
export const valibotPlugin = ({
  output: filename,
  tsconfig: config = 'tsconfig.json',
}: ValibotPluginOptions): ZeltPlugin<{ readonly http: HttpStaticCapabilities }> => ({
  name: 'valibot',
  async preBuild(ctx) {
    const app = await ctx.loadStaticApp();
    const tsconfig = resolve(ctx.cwd, config);
    const cached = await getOrCreateProgram(tsconfig);
    if (cached.isErr()) throw invalid(cached.error.message);
    const { ts, program } = cached.value;
    const schemas: import('typescript').Identifier[] = [];
    for (const { controller, routes } of app.http.getMetadata().controllers) {
      const position = await getClassDeclarationPosition(controller, { tsconfig });
      if (position.isErr()) throw invalid(position.error.message);
      const declaration = locateController(ts, program, position.value);
      if (!declaration) throw invalid(`Cannot locate top-level controller ${controller.name}`);
      const result = requestSchemas(cached.value, declaration, routes);
      if (!result.ok) throw invalid(result.error);
      schemas.push(...result.value);
    }
    const output = emitValidators(cached.value, schemas);
    if (!output.ok) throw invalid(output.error);
    const path = resolve(ctx.cwd, filename);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, output.value, 'utf8');
  },
});
