import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { resolveValidatedSchema } from './resolve-schema.lib';

it('loads JavaScript from the importing controller’s directory with or without an extension', async () => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(resolve(root, 'schema-import-'));
  try {
    await writeFile(resolve(dir, 'generated.js'), "export const Body = 'string';");
    await writeFile(resolve(dir, 'compiled.js'), "export const Body = 'number';");
    await writeFile(resolve(dir, 'compiled.ts'), "export const Body = 'boolean';");
    const load = (specifier: string) =>
      resolveValidatedSchema(
        { kind: 'import', importer: resolve(dir, 'controller.ts'), specifier, exportName: 'Body' },
        { toJsonSchema: (value) => ({ type: String(value) }) },
      );
    await expect(load('./generated')).resolves.toEqual({ type: 'string' });
    await expect(load('./compiled.js')).resolves.toEqual({ type: 'number' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps package names and resolves relative paths for custom loaders', async () => {
  const load = (specifier: string) =>
    resolveValidatedSchema(
      {
        kind: 'import',
        importer: resolve(__dirname, 'controller.ts'),
        specifier,
        exportName: 'Body',
      },
      { toJsonSchema: (value) => ({ title: value }) },
      async (modulePath) => ({ Body: modulePath }),
    );
  await expect(load('untyped-pkg')).resolves.toEqual({ title: 'untyped-pkg' });
  await expect(load('./test/fixtures/schemas/body.js')).resolves.toEqual({
    title: resolve(__dirname, 'test/fixtures/schemas/body.ts'),
  });
});
