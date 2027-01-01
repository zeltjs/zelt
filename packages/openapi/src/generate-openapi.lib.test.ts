import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Controller, createApp, Get, http } from '@zeltjs/core';
import { responseContracts } from '@zeltjs/core/inspect';
import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';
import type { ControllerRouteInfo, RouteInfo } from './generate-openapi.lib';
import { generateOpenApi, responseSchemas } from './generate-openapi.lib';
import type { JsonSchema } from './schema.types';
import { ReplyController as AlternateReply } from './test/fixtures/alternate-reply.controller';
import { ReplyController } from './test/fixtures/reply.controller';

const controller: ControllerRouteInfo = { basePath: '/items', name: 'Items', routes: [] };
const route: RouteInfo = {
  method: 'GET',
  path: '/',
  fullPath: '/items',
  methodName: 'find',
};

const typedResponse = (body: TypeInfo, status: number): TypeInfo => ({
  kind: 'object',
  properties: [
    { name: '_data', type: body, optional: false },
    { name: '_status', type: { kind: 'literal', value: status }, optional: false },
    { name: '_format', type: { kind: 'literal', value: 'json' }, optional: false },
  ],
});

const controllerResponses = (
  type: TypeInfo | undefined,
  schemas: Record<string, JsonSchema> = {},
) =>
  responseSchemas(
    controller,
    route,
    [
      {
        source: 'controller',
        responses: responseContracts(type ?? { kind: 'unknown' }, 'controller'),
      },
    ],
    schemas,
    false,
  );

describe('OpenAPI response contracts', () => {
  it('retains a known status when the body has an empty schema', () => {
    const responses = controllerResponses(
      typedResponse({ kind: 'primitive', type: 'undefined' }, 201),
    );
    expect(responses).toEqual({ '201': { description: 'OK' } });
  });

  it('extracts success, error and empty responses from a real controller', async () => {
    const metadata = await getTypeMetadata(ReplyController, {
      tsconfig: resolve(__dirname, '../tsconfig.json'),
      expandStrategy: 'always',
    });
    expect(metadata.isOk()).toBe(true);
    if (metadata.isErr()) throw metadata.error;
    const schemas = {};
    const responses = controllerResponses(
      metadata.value.methods.find((item) => item.name === 'show')?.returnType,
      schemas,
    );
    expect(Object.keys(responses)).toEqual(['200', '404', '500']);
    expect(JSON.stringify(schemas)).not.toContain('headerOperations');
    expect(JSON.stringify(schemas)).not.toContain('HTTP_REPLY_BRAND');
    expect(Object.values(schemas)).toContainEqual({
      type: 'object',
      properties: { code: { type: 'string' } },
      required: ['code'],
    });
    const empty = controllerResponses(
      metadata.value.methods.find((item) => item.name === 'empty')?.returnType,
    );
    expect(empty).toEqual({ '204': { description: 'OK' } });
  });

  it('reads a branded HTTP reply without publishing its wrapper fields', () => {
    const schemas = {};
    const responses = controllerResponses(
      {
        kind: 'object',
        properties: [
          {
            name: '__@HTTP_REPLY_BRAND@123',
            type: { kind: 'literal', value: true },
            optional: false,
          },
          { name: 'status', type: { kind: 'literal', value: 400 }, optional: false },
          { name: 'format', type: { kind: 'literal', value: 'json' }, optional: false },
          { name: 'body', type: { kind: 'primitive', type: 'string' }, optional: false },
        ],
      },
      schemas,
    );
    expect(Object.keys(responses)).toEqual(['400']);
    expect(schemas).toEqual({ Items_find_Response: { type: 'string' } });
  });

  it('ignores inherited Object.prototype property names such as constructor as reply formats', () => {
    const schemas = {};
    const responses = controllerResponses(
      {
        kind: 'object',
        properties: [
          { name: '_data', type: { kind: 'literal', value: 'ok' }, optional: false },
          { name: '_format', type: { kind: 'literal', value: 'constructor' }, optional: false },
          { name: '_status', type: { kind: 'literal', value: 200 }, optional: false },
        ],
      },
      schemas,
    );
    expect(responses).toEqual({
      default: { description: 'Unknown response from controller' },
    });
  });

  it('does not mistake a business DTO with status/body fields for an HTTP reply', () => {
    const schemas = {};
    const responses = controllerResponses(
      {
        kind: 'object',
        properties: [
          { name: 'status', type: { kind: 'literal', value: 400 }, optional: false },
          { name: 'format', type: { kind: 'literal', value: 'json' }, optional: false },
          { name: 'body', type: { kind: 'primitive', type: 'string' }, optional: false },
        ],
      },
      schemas,
    );
    expect(Object.keys(responses)).toEqual(['200']);
  });

  it('uses the status carried by TypedResponse', () => {
    const schemas = {};
    const responses = controllerResponses(
      typedResponse({ kind: 'primitive', type: 'string' }, 201),
      schemas,
    );

    expect(responses).toEqual({
      '201': {
        description: 'OK',
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/Items_find_Response' },
          },
        },
      },
    });
    expect(schemas).toEqual({ Items_find_Response: { type: 'string' } });
  });

  it('emits each status from a union response', () => {
    const schemas = {};
    const responses = controllerResponses(
      {
        kind: 'union',
        types: [
          typedResponse({ kind: 'primitive', type: 'string' }, 200),
          typedResponse({ kind: 'primitive', type: 'null' }, 404),
        ],
      },
      schemas,
    );

    expect(Object.keys(responses)).toEqual(['200', '404']);
    expect(Object.keys(schemas)).toEqual([
      'Items_find_Response_200_0',
      'Items_find_Response_404_1',
    ]);
  });

  it('treats a plain object return as a 200 JSON response', () => {
    const schemas = {};
    const responses = controllerResponses(
      {
        kind: 'object',
        properties: [{ name: 'id', type: { kind: 'primitive', type: 'number' }, optional: false }],
      },
      schemas,
    );

    expect(Object.keys(responses)).toEqual(['200']);
    expect(schemas).toEqual({
      Items_find_Response: {
        type: 'object',
        properties: { id: { type: 'number' } },
        required: ['id'],
      },
    });
  });
});

it('keeps distinct response schemas for same-named controllers at different mounts', async () => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const distDir = await mkdtemp(join(root, 'openapi-'));
  const app = createApp([
    http({
      path: '/api',
      children: [
        http({ path: '/new', controllers: [AlternateReply] }),
        http({ path: '/existing', controllers: [ReplyController] }),
      ],
    }),
  ]);
  try {
    await generateOpenApi(app.http, { distDir, tsconfig: resolve(__dirname, '../tsconfig.json') });
    const doc: unknown = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
    expect(doc).toMatchObject({
      paths: {
        '/api/new/reply/{id}': { get: { responses: { 201: expect.anything() } } },
        '/api/existing/reply/{id}': {
          get: { responses: { 200: expect.anything(), 404: expect.anything() } },
        },
      },
    });
    const runtime = await app.createRuntime();
    try {
      const result = await runtime.http.request('/api/new/reply/42');
      expect(result.status).toBe(201);
      expect(await result.json()).toEqual({ created: true });
    } finally {
      await runtime.shutdown();
    }
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
}, 30000);

it('reports symbol routes instead of publishing incomplete OpenAPI paths', async () => {
  const action = Symbol('action');
  @Controller('/items')
  class Items {
    @Get('/current') [action]() {
      return { id: 1 };
    }
  }
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const distDir = await mkdtemp(join(root, 'openapi-'));
  try {
    const api = http({ path: '/api', controllers: [Items] });
    await expect(
      generateOpenApi(api, {
        distDir,
        tsconfig: resolve(__dirname, '../tsconfig.json'),
      }),
    ).rejects.toThrow(/GET \/api\/items\/current.*Items.*Symbol\(action\)/);
  } finally {
    await rm(distDir, { recursive: true, force: true });
  }
}, 30000);
