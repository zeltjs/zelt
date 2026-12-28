import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createApp, http } from '@zeltjs/core';
import { expect, it } from 'vitest';
import { generateOpenApi } from './generate-openapi.lib';
import {
  Body,
  DynamicController,
  PrivateSchemaController,
  RequestController,
} from './test/fixtures/request.controller';

const generate = async (
  controller: typeof RequestController | typeof DynamicController | typeof PrivateSchemaController,
) => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const distDir = await mkdtemp(resolve(root, 'openapi-target-'));
  try {
    const app = createApp([http({ controllers: [controller] })]);
    await generateOpenApi(app.http, {
      distDir,
      tsconfig: resolve(__dirname, '../tsconfig.json'),
      schemaResolver: async () => ({ Body }),
      schemaAdapter: { toJsonSchema: () => ({ type: 'string' }) },
    });
    const doc: unknown = JSON.parse(await readFile(resolve(distDir, 'openapi.json'), 'utf8'));
    return doc;
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
};

it('publishes the media type selected by request()', async () => {
  await expect(generate(RequestController)).resolves.toMatchObject({
    paths: {
      '/body/form': {
        post: {
          requestBody: {
            content: {
              'multipart/form-data': {
                schema: { $ref: '#/components/schemas/RequestController_form_Request' },
              },
            },
          },
        },
      },
      '/body/json': {
        post: {
          responses: {
            400: {
              content: {
                'application/json': {
                  schema: {
                    anyOf: [
                      { $ref: expect.stringContaining('RequestController_json_Response_400_') },
                      { $ref: '#/components/schemas/ValidationErrorBody' },
                      { $ref: '#/components/schemas/Zelt_BAD_REQUEST' },
                    ],
                  },
                },
              },
            },
            415: {
              content: {
                'application/json': {
                  schema: { $ref: '#/components/schemas/Zelt_UNSUPPORTED_MEDIA_TYPE' },
                },
              },
            },
          },
          requestBody: {
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RequestController_json_Request' },
              },
            },
          },
        },
      },
    },
  });
});

it('identifies the affected handler when the media type is ambiguous', async () => {
  await expect(generate(DynamicController)).rejects.toThrow(
    'DynamicController.create: cannot resolve request target',
  );
});

it('identifies the affected handler when the local schema is not exported', async () => {
  await expect(generate(PrivateSchemaController)).rejects.toThrow(
    'PrivateSchemaController.create: cannot resolve request schema',
  );
});
