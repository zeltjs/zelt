import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { http } from '@zeltjs/core';
import { expect, it } from 'vitest';
import { generateOpenApi } from './generate-openapi.lib';
import { openapiPlugin } from './openapi-plugin.lib';
import {
  Opaque,
  PoliciesController,
  Session,
  Unavailable,
} from './test/fixtures/policies.controller';

const tsconfig = resolve(__dirname, '../tsconfig.json');
const setup = async () => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const distDir = await mkdtemp(resolve(root, 'response-contracts-'));
  return {
    distDir,
    read: () => readFile(resolve(distDir, 'openapi.json'), 'utf8'),
    cleanup: () => rm(distDir, { recursive: true, force: true }),
  };
};

it('combines controller and middleware variants and respects skipped routes', async ({
  onTestFinished,
}) => {
  const { distDir, read, cleanup } = await setup();
  onTestFinished(cleanup);
  const child = http({ controllers: [PoliciesController] });
  const app = http({
    children: [child],
    middlewares: [Session],
    errorHandlers: [Unavailable],
  }).blueprint();
  await generateOpenApi(app, { distDir, tsconfig, strict: true });
  const doc: unknown = JSON.parse(await read());
  expect(doc).toMatchObject({
    paths: {
      '/policies/private': {
        get: {
          responses: {
            401: {
              content: {
                'application/json': {
                  schema: {
                    anyOf: [
                      { $ref: '#/components/schemas/PoliciesController_item_Response' },
                      { $ref: '#/components/schemas/PoliciesController_item_Response_handler_0' },
                    ],
                  },
                },
              },
            },
            503: expect.anything(),
            500: expect.anything(),
          },
        },
      },
      '/policies/public': {
        get: { responses: { 200: expect.anything(), 503: expect.anything() } },
      },
    },
    components: {
      schemas: {
        PoliciesController_item_Response: { properties: { code: { const: 'EXPIRED' } } },
        PoliciesController_item_Response_handler_0: { properties: { code: { const: 'LOGIN' } } },
      },
    },
  });
  expect(doc).not.toHaveProperty(['paths', '/policies/public', 'get', 'responses', '401']);
});

it('identifies raw responses and refuses to overwrite the previous file in strict mode', async ({
  onTestFinished,
}) => {
  const { distDir, read, cleanup } = await setup();
  onTestFinished(cleanup);
  const app = http({ controllers: [PoliciesController], middlewares: [Opaque] }).blueprint();
  await generateOpenApi(app, { distDir, tsconfig });
  const before = await read();
  expect(JSON.parse(before)).toMatchObject({
    paths: { '/policies/private': { get: { 'x-zelt-unknown-responses': ['Opaque.use'] } } },
  });
  const plugin = openapiPlugin({ outDir: distDir, tsconfig, strict: true });
  await expect(
    plugin.preBuild?.({
      cwd: distDir,
      build: {},
      loadStaticApp: async () => ({ http: app }),
      registerGeneratedFile: () => undefined,
    }),
  ).rejects.toThrow(/GET \/policies\/private.*Opaque.use/);
  expect(await read()).toBe(before);
});
