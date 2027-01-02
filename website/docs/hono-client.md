---
---

# Hono Client

Zelt generates type-safe client types (`AppType`) for Hono's `hc` client — enabling fully type-safe API calls with IDE autocomplete.

## Overview

The `@zeltjs/hono-client` package generates `AppType` from your controller signatures. This type integrates with Hono's `hc` client to provide:

- Full TypeScript inference for request parameters and response bodies
- IDE autocomplete for API endpoints
- Compile-time type checking for API calls

## Installation

```bash
pnpm add @zeltjs/hono-client
```

## Configuration (CLI Plugin)

Add `honoClientPlugin` to your `zelt.config.ts`:

```typescript
declare function defineConfig(config: {
  entry: string;
  plugins?: any[];
}): any;
declare function honoClientPlugin(options?: {
  entry?: string;
  outDir?: string;
  output?: string;
}): any;
// ---cut---
export default defineConfig({
  entry: './dist/app.js',
  plugins: [
    honoClientPlugin({
      outDir: './generated',
      output: 'app-type.ts',
    }),
  ],
});
```

### Plugin Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `entry` | `string` | config.entry | Path to built app module |
| `outDir` | `string` | `'./generated'` | Output directory |
| `output` | `string` | `'app-type.ts'` | Output filename |
| `module` | `HttpMountableFeatureModule` | every controller in the app | Generate only the controllers of this http module |
| `portable` | `boolean` | `false` | Emit a self-contained type file with resolved types instead of imports into `distDir` |
| `strict` | `boolean` | `false` | Stop generation with an error when any unknown response (raw `Response`, `unknown`, etc.) is present; when `false`, emit with warnings |
| `onWarn` | `(message: string) => void` | CLI warning output | Warning callback invoked when an unknown response is detected |
| `allowExternalImports` | `readonly string[]` | `['hono']` | Additional external package names allowed to remain as `import(...)` references when `portable: true` (`hono` is always allowed) |

### Generating a single module

Controllers that cannot be imported from source, such as the endpoint that `graphql()` mounts, stop generation. Put the controllers the client calls in their own `http()` module and pass it as `module`. Route paths keep the prefixes of the modules they are mounted under. Controllers are matched by the module they are mounted through, so other modules that reuse the same controller class or class name are left out, and a module mounted in several places generates routes for each mount.

```typescript
import { defineConfig } from '@zeltjs/cli';
import { Controller, createApp, Get, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { honoClientPlugin } from '@zeltjs/hono-client';

@Controller('/users')
export class UserController {
  @Get('/')
  list() {
    return [{ id: '1' }];
  }
}

export const commands = http({ path: '/commands', controllers: [UserController] });
export const app = createApp([
  http({ children: [commands, graphql({ path: '/graphql', resolvers: [] })] }),
]);

export default defineConfig({
  app: () => app,
  plugins: [honoClientPlugin({ module: commands })],
});
```

## Generating AppType

Run `zelt build` to generate the type file:

```bash
pnpm zelt build
```

This generates `<outDir>/<output>` (default: `generated/app-type.ts`) containing the `AppType`.

## Programmatic Generation

When your build is not driven by the Zelt CLI — an electron-vite pipeline, a custom build script, a monorepo task runner — use `GeneratorService.generateFromApp()` directly. It takes the `http` feature of your app and returns the generated type source as a string:

```typescript
import { createApp, http } from '@zeltjs/core';
import { GeneratorService } from '@zeltjs/hono-client';
declare function writeFileSync(path: string, data: string, encoding: 'utf-8'): void;
const app = createApp([http({ controllers: [] })]);
// ---cut---
const generator = new GeneratorService();
const content = await generator.generateFromApp(app.http, { distDir: './dist' });

writeFileSync('./dist/app-type.generated.ts', content, 'utf-8');
```

Run this as a build step after your app modules are compiled — for example a script executed by `node` against the built output, or an electron-vite `buildStart` hook.

### Generate Options

| Option | Type | Description |
|--------|------|-------------|
| `distDir` | `string` | Directory of the built app output; generated imports are resolved against it |
| `portable` | `boolean` | Emit a self-contained type file with resolved literal types instead of imports into `distDir` |
| `tsconfig` | `string` | Path to the TypeScript project used for portable output and error handler analysis. Regenerate after changing handler signatures. |
| `projectRoot` | `string` | Project root for path resolution (required when `portable: true`) |
| `allowExternalImports` | `readonly string[]` | Additional external packages allowed as `import(...)` in portable output (e.g. `['valibot']`); `hono` is always allowed |
| `strict` | `boolean` | Stop generation with an error when any unknown response is present (when `false`, generation continues; pass `onWarn` to receive warnings) |
| `onWarn` | `(message: string) => void` | Warning callback invoked when an unknown response is detected (required to receive warnings when calling `generateFromApp()` directly; `honoClientPlugin` forwards warnings to the CLI logger by default) |

Use `portable: true` when the generated file is consumed outside the server package — for example an Electron renderer or a separate frontend workspace that cannot import from the server's `dist`. By default, only `hono` imports remain in portable output: other external types (such as framework error types) are expanded inline, while non-allowlisted symbol-only brand/flavor types are stripped from intersections (so branded primitives become plain primitives like `string` on the client side). Pass `allowExternalImports` if the client shares packages like `valibot` and you want their exported types (such as `Brand` or `Flavor`) preserved.

### Generated app-type.ts

```typescript
import type { Route, BuildAppType } from '@zeltjs/hono-client';
// ---cut---
// THIS FILE IS GENERATED BY @zeltjs/hono-client. DO NOT EDIT.

export type AppType = BuildAppType<[
  Route<'GET', '/hello/:name', () => { message: string }>,
  Route<'POST', '/hello', (input: { name: string }) => { id: string }>,
]>;
```

## Using AppType

### Type-Safe API Client

```typescript
type AppType = {
  hello: {
    ':name': {
      $get(args: { param: { name: string } }): Promise<Response & { json(): Promise<{ message: string }> }>;
    };
  };
};
declare function hc<T>(baseUrl: string): T;
// ---cut---
const client = hc<AppType>('https://api.example.com');

// Fully typed - IDE autocomplete and type checking
const response = await client.hello[':name'].$get({
  param: { name: 'world' },
});

if (response.ok) {
  const data = await response.json();
  // data is typed as { message: string }
  console.log(data.message);
}
```

### Testing with Type-Safe Client

```typescript
import { createApp, Controller, Get, request, http } from '@zeltjs/core';
declare function describe(name: string, fn: () => void): void;
declare function it(name: string, fn: () => Promise<void>): void;
declare function expect(value: any): { toBe(expected: any): void };
type AppType = {
  hello: {
    ':name': {
      $get(args: { param: { name: string } }): Promise<Response & { json(): Promise<{ message: string }> }>;
    };
  };
};
declare function hc<T>(baseUrl: string, options?: { fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> }): T;

@Controller('/hello')
class HelloController {
  @Get('/:name')
  greet(req = request()) { const name = req.pathParam('name'); return { message: `Hello, ${name}!` }; }
}

const app = createApp([http({ controllers: [HelloController] })]);
const readyApp = await app.createRuntime();
// ---cut---
describe('Hello API', () => {
  const client = hc<AppType>('http://localhost', {
    fetch: (input, init) => readyApp.http.fetch(new Request(input, init)),
  });

  it('should return greeting', async () => {
    const res = await client.hello[':name'].$get({
      param: { name: 'world' },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.message).toBe('Hello, world!');
  });
});
```

## How It Works

1. **Metadata Extraction** — Reads route metadata from your Zelt app at build time
2. **Type Generation** — Generates `AppType` from the extracted route information
3. **Client Integration** — The generated type integrates with Hono's `hc` client

The generated `AppType` maps your controller routes to Hono's route types, enabling the `hc` client to infer parameter and response types automatically.

## Mixed success and error replies

Return plain data for JSON 200 and use `response()` for an explicit status. The plugin preserves each status/body pair instead of wrapping the whole union as JSON 200. The server reply data does not depend on Hono; this package translates it to Hono's client schema.

```typescript
import { response } from '@zeltjs/core';

function findUser(found: boolean, res = response()) {
  if (!found) return res.status(404).json({ code: 'NOT_FOUND' });
  return { id: 'user-1' };
}
```

With the default handler, the generated client sees status `200 | 404 | 500` and narrows `res.json()` to the matching body. JSON serialization is reflected in the client type, including `Date` values becoming strings. Redirects and empty replies do not declare a JSON body.

Both standard and portable clients include replies from the effective middleware and error handlers. Export the classes referenced by the generator. Returning `next()` passes through the downstream result. Arbitrary body transformations cannot be inferred.

`UnknownResponses<AppType>` identifies opaque branches by `method`, `path` and `source`. `ErrorResponses<AppType>` lists the known 4xx and 5xx responses with their status, format and body per route. To check a business API in CI, generate the client with its `module` and include these checks in your TypeScript project.

```ts
// @filename: generated/app-type.ts
import type { BuildAppType, Route } from '@zeltjs/hono-client';
import type { HttpReply } from '@zeltjs/core';
type Failure = () => HttpReply<{ code: 'FAILED' }, 500>;
export type AppType = BuildAppType<[
  Route<'GET', '/orders', () => { id: string }[], [], [['AppErrors', Failure]], 'none'>
]>;

// @filename: contract-check.ts
// ---cut---
import type { ErrorResponses, UnknownResponses } from '@zeltjs/hono-client';
import type { AppType } from './generated/app-type';

type AssertNever<T extends never> = T;
export type NoOpaqueReplies = AssertNever<UnknownResponses<AppType>>;
export type OnlyCodedErrors = AssertNever<
  Exclude<ErrorResponses<AppType>, { format: 'json'; body: { code: string } }>
>;
```

The default handler can return any response supplied by an `HTTPException`, so it fails the first check. If your module does not use that feature, register `StrictErrorHandler` last in its [error handler](./error-handling.md) list.

```ts
import { http, StrictErrorHandler } from '@zeltjs/core';

export const api = http({
  errorHandlers: [StrictErrorHandler],
});
```

Input errors from `request(schema)` keep their 400 and 415 responses. Other unhandled exceptions, including `HTTPException`, return 500 with `INTERNAL_ERROR`. The generator still rejects unknown responses returned directly by controllers or middleware when `strict: true`.
