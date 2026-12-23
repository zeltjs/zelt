import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Controller, createApp, http, Post, request } from '@zeltjs/core';
import { expect, it } from 'vitest';
import { generateOpenApi } from './generate-openapi.lib';

const Body = {
  '~standard': { version: 1, vendor: 'test', validate: (value: unknown) => ({ value }) },
} as const;

const formOptions = { target: 'form' } as const;
@Controller('/upload')
class FormController {
  @Post('/')
  upload(input = request(Body, formOptions)) {
    return input.body();
  }
}

const options = (): { target: 'form' | 'json' } => formOptions;
@Controller('/dynamic')
class DynamicController {
  @Post('/')
  upload(input = request(Body, options())) {
    return input.body();
  }
}

it('publishes the inferred media type and preserves the last spec on an ambiguous target', async () => {
  const root = resolve(import.meta.dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const distDir = await mkdtemp(resolve(root, 'request-target-'));
  const generate = (controller: typeof FormController | typeof DynamicController) =>
    generateOpenApi(createApp([http({ controllers: [controller] })]).http, {
      distDir,
      tsconfig: resolve(import.meta.dirname, '../tsconfig.json'),
      schemaResolver: async () => ({ Body }),
      schemaAdapter: { toJsonSchema: () => ({ type: 'object' }) },
    });
  try {
    await generate(FormController);
    const path = resolve(distDir, 'openapi.json');
    const previous = await readFile(path, 'utf8');
    expect(JSON.parse(previous)).toMatchObject({
      paths: { '/upload': { post: { requestBody: { content: { 'multipart/form-data': {} } } } } },
    });
    await expect(generate(DynamicController)).rejects.toThrow(
      'Cannot determine request target for DynamicController.upload',
    );
    expect(await readFile(path, 'utf8')).toBe(previous);
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
}, 30_000);
