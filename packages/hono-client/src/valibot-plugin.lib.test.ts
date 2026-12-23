import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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

const generate = async (controller: typeof Users | typeof Private) => {
  const app = createApp([http({ controllers: [controller] })]);
  await valibotPlugin({ output }).preBuild?.({
    cwd,
    build: {},
    loadStaticApp: async () => app,
    registerGeneratedFile: () => undefined,
  });
};

it('exports only mounted schemas and preserves constraints', async () => {
  await generate(Users);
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
});
