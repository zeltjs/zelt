import fs, { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes } from 'node:fs/promises';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeGeneratedTypeScript } from './build-files.lib';
import { sweepStaleOutputs } from './outputs-ledger.lib';
import { runPreBuildHooks } from './plugin-runner.lib';

let cwd: string;
beforeEach(async () => {
  await mkdir('.tmp', { recursive: true });
  cwd = await mkdtemp(resolve('.tmp/build-files-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(cwd, { recursive: true, force: true });
});

const build = async (filename: string, content = 'export {};') => {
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
            await writeGeneratedTypeScript(ctx, filename, content);
          },
        },
      ],
    },
    loadStaticApp: async () => app(),
    registerGeneratedFile: (path) => generated.push(path),
  });
  return sweepStaleOutputs(cwd, generated);
};
it('removes the old TypeScript output after a plugin changes its destination', async () => {
  await build('generated/old.ts');
  await build('generated/new.ts');
  await expect(readFile(resolve(cwd, 'generated/old.ts'))).rejects.toMatchObject({
    code: 'ENOENT',
  });
  expect(await readFile(resolve(cwd, 'generated/new.ts'), 'utf8')).toContain('export {};');
});

it('keeps unchanged output registered without touching the file', async () => {
  const filename = 'src/validator.ts';
  const path = resolve(cwd, filename);
  await build(filename);
  await utimes(path, 1, 1);
  const before = await stat(path);
  await build(filename);
  expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
});

it('keeps the previous module and removes temporary files when replacement fails', async () => {
  const filename = 'src/validator.ts';
  const path = resolve(cwd, filename);
  await build(filename);
  const previous = await readFile(path, 'utf8');
  vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('replacement failed'));
  await expect(build(filename, 'export const changed = true;')).rejects.toThrow(
    'replacement failed',
  );
  expect(await readFile(path, 'utf8')).toBe(previous);
  expect(await readdir(resolve(cwd, 'src'))).toEqual(['validator.ts']);
});
