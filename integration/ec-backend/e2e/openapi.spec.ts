import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { SchemaResolver } from '@zeltjs/openapi';
import { generateOpenApi } from '@zeltjs/openapi';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';
import { beforeAll, describe, expect, it } from 'vitest';

import { app } from '../src/app';

const tsconfig = resolve(__dirname, '../tsconfig.json');

const schemaResolver: SchemaResolver = async (modulePath) =>
  (await import(modulePath)) as Record<string, unknown>;

type OpenApiDoc = {
  paths: Record<string, Record<string, unknown>>;
  info: { title: string; version: string };
};

describe('OpenAPI generation', () => {
  let doc: OpenApiDoc;
  beforeAll(async () => {
    const root = resolve(__dirname, '../../../.tmp');
    await mkdir(root, { recursive: true });
    const dist = await mkdtemp(join(root, 'ec-openapi-'));
    try {
      await generateOpenApi(app.http, {
        distDir: dist,
        tsconfig,
        title: 'EC Backend API',
        version: '1.0.0',
        schemaAdapter: valibotAdapter,
        schemaResolver,
      });

      doc = JSON.parse(await readFile(join(dist, 'openapi.json'), 'utf8')) as OpenApiDoc;
    } finally {
      await rm(dist, { recursive: true, force: true });
    }
  }, 30_000);

  it('generates spec with all endpoints', () => {
    expect(doc.info.title).toBe('EC Backend API');
    expect(doc.info.version).toBe('1.0.0');

    const paths = Object.keys(doc.paths);

    expect(paths).toContain('/api/auth/register');
    expect(paths).toContain('/api/auth/login');
    expect(paths).toContain('/api/auth/me');
    expect(paths).toContain('/api/products');
    expect(paths).toContain('/api/products/{id}');
    expect(paths).toContain('/api/cart');
    expect(paths).toContain('/api/cart/items');
    expect(paths).toContain('/api/cart/items/{productId}');
    expect(paths).toContain('/api/orders');
    expect(paths).toContain('/api/orders/{id}');
  });

  it('includes request body schemas for POST endpoints', () => {
    const registerPath = doc.paths['/api/auth/register'] as Record<
      string,
      { requestBody?: unknown }
    >;
    expect(registerPath?.post?.requestBody).toBeDefined();

    const productPath = doc.paths['/api/products'] as Record<string, { requestBody?: unknown }>;
    expect(productPath?.post?.requestBody).toBeDefined();
  });
});
