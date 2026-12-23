import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GENERATED_FILE_HEADER_MARKER } from '@zeltjs/cli';
import { Controller, createApp, http, Post, request as req } from '@zeltjs/core';
import * as v from 'valibot';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { valibotPlugin } from './valibot-plugin.lib';

const minimum = 3;
const Name = v.pipe(v.string(), v.minLength(minimum));
const Body = v.object({ name: Name });
@Controller('/users')
class Users {
  @Post('/')
  create(input = req(Body)) {
    return input.body();
  }
}
const PrivateBody = v.pipe(
  v.string(),
  v.check((value) => value !== 'server-only'),
);
@Controller('/private')
class Private {
  @Post('/')
  create(input = req(PrivateBody)) {
    return input.body();
  }
}

const cwd = resolve(import.meta.dirname, '..');
const tmp = resolve(cwd, '.tmp');
let output: string;
beforeEach(async () => {
  await mkdir(tmp, { recursive: true });
  output = resolve(await mkdtemp(resolve(tmp, 'validator-')), 'validator.ts');
});
afterEach(async () => {
  await rm(resolve(output, '..'), { recursive: true, force: true });
});

const generate = async (controller: new () => object, tsconfig = 'tsconfig.json') => {
  const registered: string[] = [];
  const app = createApp([http({ controllers: [controller] })]);
  await valibotPlugin({ output, tsconfig }).preBuild?.({
    cwd,
    build: {},
    loadStaticApp: async () => app,
    registerGeneratedFile: (path) => registered.push(path),
  });
  return registered;
};

it('exports only mounted schemas and preserves constraints', async () => {
  expect(await generate(Users)).toEqual([output]);
  expect(await readFile(output, 'utf8')).toContain(GENERATED_FILE_HEADER_MARKER);
  const generated = await import(pathToFileURL(output).href);
  expect(Object.keys(generated)).toEqual(['Body']);
  expect(v.safeParse(generated.Body, { name: 'ab' }).success).toBe(false);
  expect(v.safeParse(generated.Body, { name: 'abc' }).success).toBe(true);
  expect(await readFile(output, 'utf8')).not.toContain('server-only');
}, 30_000);
it('rejects callbacks before replacing the last successful output', async () => {
  await writeFile(output, 'previous');
  await expect(generate(Private)).rejects.toThrow('Unsupported expression');
  expect(await readFile(output, 'utf8')).toBe('previous');
}, 30_000);

it('refreshes inherited quoted routes with parenthesized requests after edits', async () => {
  const project = resolve(output, '..');
  const source = resolve(project, 'users.ts');
  const tsconfig = resolve(project, 'tsconfig.json');
  await writeFile(
    tsconfig,
    JSON.stringify({
      files: ['users.ts'],
      compilerOptions: { module: 'esnext', moduleResolution: 'bundler' },
    }),
  );
  const controllerSource = (minimum: number) => `
    import { Controller, Post, request } from '@zeltjs/core';
    import * as v from 'valibot';
    const Body = v.pipe(v.string(), v.minLength(${minimum}));
    class Base {
      @Post('/')
      'create'(input = (request(Body))) { return input.body(); }
    }
    @Controller('/users')
    export class Users extends Base {}
  `;
  await writeFile(source, controllerSource(3));
  const { Users: Inherited } = await import(pathToFileURL(source).href);
  await generate(Inherited, tsconfig);
  const url = pathToFileURL(output).href;
  expect(v.safeParse((await import(`${url}?first`)).Body, 'abc').success).toBe(true);
  await writeFile(source, controllerSource(5));
  await generate(Inherited, tsconfig);
  const updated = await import(`${url}?second`);
  expect(v.safeParse(updated.Body, 'abc').success).toBe(false);
  expect(v.safeParse(updated.Body, 'abcde').success).toBe(true);
}, 30_000);
