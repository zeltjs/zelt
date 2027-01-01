---
---

# Controllers

Controllers are responsible for handling incoming **requests** and returning **responses** to the client.

## Defining Controllers

A controller is a class decorated with `@Controller()`. The decorator accepts a path prefix that will be prepended to all routes defined in the controller.

```typescript
import { Controller, Get, Post, response } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';

const CreateUserBody = v.object({
  name: v.string(),
  email: v.pipe(v.string(), v.email()),
});

@Controller('/users')
export class UserController {
  @Get('/')
  findAll() {
    return { users: [] };
  }

  @Get('/:id')
  findOne(req = request()) {
    const id = req.pathParam('id');
    return { id, name: 'John Doe' };
  }

  @Post('/')
  async create(req = request(CreateUserBody), res = response()) {
    const body = await req.body();
    return res.json({ id: '1', ...body }, 201);
  }
}

// ---cut-after---
import { expect, test } from 'vitest';

test('UserController.findAll returns users array', () => {
  const controller = new UserController();
  expect(controller.findAll()).toEqual({ users: [] });
});
```

## Route Path Rules

The `@Controller` prefix and method decorator path are joined to form the final route. Trailing slashes are stripped; leading slashes on the method path are optional.

| Controller Prefix | Method Path | Final Route |
|-------------------|-------------|-------------|
| `'/users'` | `'/'` | `/users` |
| `'/users'` | `'/:id'` | `/users/:id` |
| `'/api'` | `'/users'` | `/api/users` |
| `'/'` | `'/hello'` | `/hello` |
| `'/api/v1'` | `'/users/:id'` | `/api/v1/users/:id` |

:::tip
Both `@Get('/items')` and `@Get('items')` produce the same result — a leading slash is added automatically if missing.
:::

## HTTP Method Decorators

Zelt provides decorators for all standard HTTP methods:

| Decorator | HTTP Method |
|-----------|-------------|
| `@Get()` | GET |
| `@Post()` | POST |
| `@Put()` | PUT |
| `@Patch()` | PATCH |
| `@Delete()` | DELETE |

```typescript
import { Controller, Get, Post, Put, Patch, Delete } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';
const schema = v.object({ name: v.string() });
// ---cut---
@Controller('/items')
export class ItemController {
  @Get('/')
  findAll() { /* ... */ }

  @Get('/:id')
  findOne(req = request()) {
    const id = req.pathParam('id');
    /* ... */
  }

  @Post('/')
  async create(req = request(schema)) {
    const body = await req.body();
    /* ... */
  }

  @Put('/:id')
  async update(req = request(schema)) {
    const id = req.pathParam('id');
    const body = await req.body();
    /* ... */
  }

  @Patch('/:id')
  async patch(req = request(schema)) {
    const id = req.pathParam('id');
    const body = await req.body();
    /* ... */
  }

  @Delete('/:id')
  remove(req = request()) {
    const id = req.pathParam('id');
    /* ... */
  }
}
```

## Route Parameters

Inject `request()` as a handler parameter and use `req.pathParam()` to extract route parameters:

```typescript
import { Controller, Get, request } from '@zeltjs/core';
// ---cut---
@Controller('/items')
class ItemController {
  @Get('/:category/:id')
  findOne(req = request()) {
    const category = req.pathParam('category');
    const id = req.pathParam('id');
    return { category, id };
  }
}
```

## Request Body

### With Validation (Recommended)

Use `request()` with a Valibot schema to validate and type the request body:

```typescript
import { Controller, Post } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';
// ---cut---
const CreatePostBody = v.object({
  title: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  content: v.string(),
  tags: v.optional(v.array(v.string())),
});

@Controller('/posts')
class PostController {
  @Post('/')
  async create(req = request(CreatePostBody)) {
    const body = await req.body();
    // body is fully typed as { title: string; content: string; tags?: string[] }
    return { id: '1', ...body };
  }
}
```

If validation fails, Zelt automatically returns a 400 response with detailed error information.

### Without Validation

For cases where you don't need validation (e.g., accepting arbitrary JSON), inject `request()` and use `req.body()`:

```typescript
import { Controller, Post, request } from '@zeltjs/core';
// ---cut---
@Controller('/webhooks')
class WebhookController {
  @Post('/github')
  async handleGithubWebhook(req = request()) {
    const payload = await req.body();
    // payload is typed as unknown
    return { received: true };
  }
}
```

See [Request & Response Primitives](./primitives.md) for more details on `request()` and other request helpers.

## Returning Responses

Controller methods support two return styles:

### Plain Return (Recommended for 200 OK)

Simply return a value — Zelt automatically serializes it as JSON with status 200:

```typescript
import { Controller, Get } from '@zeltjs/core';
// ---cut---
@Controller('/users')
class UserController {
  @Get('/')
  findAll() {
    return { users: [] }; // → 200 OK, Content-Type: application/json
  }

  @Get('/health')
  health() {
    return 'OK'; // → 200 OK, Content-Type: application/json
  }
}
```

### response() (For Custom Status Codes or Headers)

Use `response()` when you need a status code other than 200, custom headers, or redirects:

```typescript
import { Controller, Post, Delete, response } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';
const schema = v.object({ name: v.string() });
// ---cut---
@Controller('/users')
class UserController {
  @Post('/')
  async create(req = request(schema), res = response()) {
    const body = await req.body();
    return res.json({ id: '1', ...body }, 201); // 201 Created
  }

  @Delete('/:id')
  remove(req = request()) {
    const id = req.pathParam('id');
    return response().status(204).empty(); // 204 No Content
  }
}
```

`response()` is a context-independent, immutable builder. `header()`, `status()`, and cookie methods return a new builder. Terminal methods such as `json()` return typed HTTP reply data; Zelt renders it into a Web `Response` during HTTP execution. A proxy can return a native `Response` directly. Generators mark `Response` and `unknown` as opaque responses. Returning an unfinished builder is an error.

```typescript
import { response } from '@zeltjs/core';
const base = response().header('Cache-Control', 'no-store');
const success = base.json({ ok: true }); // 200
const failure = base.status(400).json({ code: 'INVALID_INPUT' }); // 400
```

The status literal survives chaining and can be converted by `@zeltjs/hono-client` for client-side narrowing. Bare values remain JSON responses with status 200.

### When to Use Which

| Scenario | Approach |
|----------|----------|
| Return JSON with 200 | `return { data }` |
| Return JSON with custom status (201, 400, 500, etc.) | `response().status(status).json(data)` |
| Return 204/304 without a body | `response().status(status).empty()` |
| Set custom headers | `response().header(name, value).json(data)` |
| Redirect | `response().redirect(url)` |
| Set cookies | `response().setCookie(name, value).json(data)` |
| Stream response | `response().stream(cb)` / `response().sse(cb)` |

See [Request & Response Primitives](./primitives.md) for the full `response()` API.

## Custom Response Status

Use `response()` to control the HTTP status code:

```typescript
import { Controller, Post, Delete, response } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';
const schema = v.object({ name: v.string() });
// ---cut---
@Controller('/items')
class ItemController {
  @Post('/')
  async create(req = request(schema), res = response()) {
    const body = await req.body();
    const created = { id: '1', ...body };
    return res.json(created, 201); // Returns 201 Created
  }

  @Delete('/:id')
  remove(req = request()) {
    const id = req.pathParam('id');
    // Perform delete operation
    return response().status(204).empty(); // Returns 204 No Content
  }
}
```

## Registering Controllers

Controllers must be registered in `createApp()`:

```typescript
import { createApp, Controller, Get, Post, response, http } from '@zeltjs/core';
import { request } from '@zeltjs/core';
import * as v from 'valibot';

const CreateUserBody = v.object({ name: v.string(), email: v.pipe(v.string(), v.email()) });
@Controller('/users') class UserController {
  @Get('/') findAll() { return { users: [] }; }
  @Get('/:id') findOne(req = request()) { const id = req.pathParam('id'); return { id }; }
  @Post('/') async create(req = request(CreateUserBody), res = response()) { const body = await req.body(); return res.json({ id: '1', ...body }, 201); }
}
@Controller('/posts') class PostController {
  @Get('/') findAll() { return { posts: [] }; }
}
// ---cut---
export const app = createApp([http({
    controllers: [UserController, PostController],
  })]);
```

## Next Steps

- Learn about [Middleware](./middleware.md) for request/response processing
