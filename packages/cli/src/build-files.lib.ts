import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { clearProgramCache } from '@zeltjs/decorator-metadata/inspect';
import type { BuildContext } from './config/config.types';
import { GENERATED_FILE_HEADER_MARKER } from './outputs-ledger.lib';

export const createTsconfigResolver = (cwd: string) => {
  const prepared = new Set<string>();
  return (config = 'tsconfig.json'): string => {
    const path = resolve(cwd, config);
    if (!prepared.has(path)) {
      clearProgramCache(path);
      prepared.add(path);
    }
    return path;
  };
};

// Direct hook calls have no runner to share a program with other plugins.
export const prepareBuildTsconfig = (ctx: BuildContext, config?: string): string =>
  (ctx.prepareTsconfig ?? createTsconfigResolver(ctx.cwd))(config);

export const writeGeneratedTypeScript = async (
  ctx: BuildContext,
  filename: string,
  content: string,
): Promise<void> => {
  const path = resolve(ctx.cwd, filename);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `// ${GENERATED_FILE_HEADER_MARKER}\n${content}`, 'utf8');
  ctx.registerGeneratedFile(path);
};
