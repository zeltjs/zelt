import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { writeGeneratedTypeScript } from './build-files.lib';
import { sweepStaleOutputs } from './outputs-ledger.lib';
import { runPreBuildHooks } from './plugin-runner.lib';

it('removes the old TypeScript output after a plugin changes its destination', async () => {
  await mkdir('.tmp', { recursive: true });
  const cwd = await mkdtemp(resolve('.tmp/build-files-'));
  const build = async (filename: string) => {
    const generated: string[] = [];
    const app = () => ({});
    await runPreBuildHooks({
      cwd,
      config: {
        app,
        plugins: [
          {
            name: 'test',
            async preBuild(ctx) {
              await writeGeneratedTypeScript(ctx, filename, 'export {};');
            },
          },
        ],
      },
      loadStaticApp: async () => app(),
      registerGeneratedFile: (path) => generated.push(path),
    });
    return sweepStaleOutputs(cwd, generated);
  };
  try {
    await build('generated/old.ts');
    await build('generated/new.ts');
    await expect(readFile(resolve(cwd, 'generated/old.ts'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(await readFile(resolve(cwd, 'generated/new.ts'), 'utf8')).toContain('export {};');
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
