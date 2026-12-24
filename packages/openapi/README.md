# @zeltjs/openapi

[![Documentation](https://img.shields.io/badge/docs-zeltjs.com-blue)](https://zeltjs.com)

OpenAPI schema generator for Zelt applications.

**[Read the Documentation](https://zeltjs.com)**

## Installation

```bash
npm install @zeltjs/openapi
```

## Usage

### CLI

```bash
npx zelt-openapi generate --config zelt.config.ts
```

### Programmatic

```typescript
import { createApp, Controller, Get } from '@zeltjs/core';
import { generateOpenApi } from '@zeltjs/openapi';

@Controller('/hello')
class HelloController {
  @Get('/')
  greet() {
    return { message: 'Hello!' };
  }
}

const app = createApp({ controllers: [HelloController] });
const result = await generateOpenApi(app, { distDir: './dist', info: { title: 'API', version: '1.0.0' } });
console.log(result);
```

### Request bodies

Pass a named, exported schema directly to `request()`. OpenAPI uses the inferred
return type of `request()` to select the media type. Omitting the target gives
`application/json`. For `multipart/form-data`, preserve the literal type when
sharing options across handlers.

```ts
const options = { target: 'form' } as const;

@Controller('/files')
class FileController {
  @Post('/upload')
  upload(req = request(UploadBody, options)) {
    return req.body();
  }
}
```

If the type permits both targets, generation fails with the controller and
method name. Enable `strictNullChecks` so TypeScript preserves the possibility
of omitted options in unions such as `{ target: 'form' } | undefined`.
Wrappers that hide the schema reference cannot supply the schema value to OpenAPI.
