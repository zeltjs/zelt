---
---

# OpenAPI

Zelt reads each route, its middleware and its error handlers from `resolveRoutes(app.http)`. Different schemas for the same status and media type use `anyOf` to allow overlapping matches. When each schema requires a distinct literal `code`, Zelt uses `oneOf`. A native `Response` or an entirely `unknown` return value emits a `default` response identifying its source along with a warning (OpenAPI `default` does not cover already documented statuses). If only the body is unknown, as in `response().status(201).json<unknown>(data)`, the specification keeps 201 and the JSON media type and emits a warning. Setting `strict: true` stops generation with an error in both cases.

If a selected route uses a symbol as its method name, OpenAPI and Hono Client generation stops with an error identifying the HTTP method, path and controller method. Use a string method name for generated routes. Hono Client checks only the selected module and its descendants when you specify a module.

Zelt automatically generates OpenAPI 3.1 specifications from your controllers — no decorators or annotations required.

## Overview

The `@zeltjs/openapi` package analyzes your controller method signatures at build time and generates a standard OpenAPI 3.1 specification.

## Installation

import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

<Tabs groupId="pkg-manager">
  <TabItem value="npm" label="npm" default>
    ```bash
    npm install @zeltjs/openapi
    ```
  </TabItem>
  <TabItem value="pnpm" label="pnpm">
    ```bash
    pnpm add @zeltjs/openapi
    ```
  </TabItem>
  <TabItem value="bun" label="bun">
    ```bash
    bun add @zeltjs/openapi
    ```
  </TabItem>
</Tabs>

### With the Valibot adapter

If you're generating schemas from Valibot, use `@zeltjs/validator-valibot/openapi` and install `@valibot/to-json-schema`:

<Tabs groupId="pkg-manager">
  <TabItem value="npm" label="npm" default>
    ```bash
    npm install @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
  <TabItem value="pnpm" label="pnpm">
    ```bash
    pnpm add @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
  <TabItem value="bun" label="bun">
    ```bash
    bun add @zeltjs/openapi @valibot/to-json-schema
    ```
  </TabItem>
</Tabs>

:::tip Version Compatibility
`@valibot/to-json-schema` must match your `valibot` version. See [Validation - Installation](./validation.md#installation) for details.
:::

## Configuration

Create a `zelt.config.ts` file in your project root:

```ts
// @filename: src/app.ts
import { createApp, http } from '@zeltjs/core';
export const app = createApp([http({ controllers: [] })]);

// @filename: zelt.config.ts
// ---cut---
import { defineConfig } from '@zeltjs/cli';
import { openapiPlugin } from '@zeltjs/openapi';

export default defineConfig({
  app: () => import('./src/app').then(m => m.app),
  plugins: [openapiPlugin({
    outDir: './generated',
    tsconfig: './tsconfig.json',
  })],
  build: { entry: './src/node.ts', outDir: './dist' },
});
```

When using Valibot request schemas, install `@zeltjs/validator-valibot` and `@valibot/to-json-schema`, then pass `schemaAdapter: valibotAdapter` from `@zeltjs/validator-valibot/openapi` to `openapiPlugin()`.

Run `pnpm zelt build` to write `generated/openapi.json`. Set `strict: true` to fail the build on an opaque response with its route and source. Pass `module: api` to select the mounted `api` module and its descendants. The default handler passes through `HTTPException`, so strict modules need a [terminal error handler](./error-handling.md#response-contracts).

## Generated openapi.json

Standard OpenAPI 3.1 specification:

```json
{
  "openapi": "3.1.0",
  "info": {
    "title": "zelt app",
    "version": "0.0.0"
  },
  "paths": {
    "/hello/{name}": {
      "get": {
        "parameters": [...],
        "responses": {...}
      }
    }
  },
  "components": {
    "schemas": {...}
  }
}
```

## How It Works

Zelt uses a "zero-annotation" approach inspired by [Scramble](https://scramble.dedoc.co/):

1. **Static Analysis** — Analyzes controller method signatures at build time
2. **Type Extraction** — Extracts request/response types from TypeScript types
3. **Schema Generation** — Converts TypeScript types to JSON Schema for OpenAPI

This means your runtime code stays clean — no decorators or schema definitions needed beyond what you already write for validation.
