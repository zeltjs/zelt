import { expect, it, onTestFinished, vi } from 'vitest';
import type { HttpExecutionResult, HttpModuleRef, Next } from '../../index';
import {
  Authorized,
  Controller,
  CorsConfig,
  collectControllers,
  createApp,
  ErrorHandler,
  Get,
  HTTPException,
  http,
  Middleware,
  MiddlewareWithOptions,
  middlewareOptions,
  Post,
  RoleMiddleware,
  request,
  resolveRoutes,
  response,
  SecureHeadersMiddleware,
  SkipMiddleware,
  StrictErrorHandler,
  setUser,
  UseMiddleware,
  withResponseHeaders,
} from '../../index';

it('reads only the requested part of the module tree and rejects cycles on traversal', () => {
  const leaf = http({});
  const read = vi.spyOn(leaf, 'blueprint');
  const root = http({ children: [leaf] }).blueprint();
  expect(root.getControllers()).toEqual([]);
  expect(root.getChildren()[0]).toBe(leaf);
  expect(read).not.toHaveBeenCalled();
  const unused = () => {
    throw new Error('not needed');
  };
  expect(
    collectControllers({
      blueprint: () => ({ ...root, getMiddlewares: unused, getErrorHandlers: unused }),
    }),
  ).toEqual([]);
  const cycle: HttpModuleRef = { blueprint: () => ({ ...root, getChildren: () => [cycle] }) };
  expect(() => resolveRoutes(cycle)).toThrow(/Circular HTTP module/);
  expect(() => collectControllers(cycle)).toThrow(/Circular HTTP module/);
});

it('takes ownership from each mount when wrappers share a plain declaration', () => {
  @Controller('/items')
  class Page {
    @Get('/') list() {
      return [];
    }
  }
  const declaration = {
    path: '/shared',
    getControllers: () => [Page],
    getMiddlewares: () => [],
    getErrorHandlers: () => [],
    getChildren: () => [],
  };
  const blueprint = () => declaration;
  const left = { blueprint };
  const right = { blueprint };
  const root = {
    blueprint: () => ({
      ...declaration,
      path: '/api',
      getControllers: () => [],
      getChildren: () => [left],
    }),
  };
  const routes = resolveRoutes(root);
  expect(routes[0]?.fullPath).toBe('/api/shared/items');
  expect(routes[0]?.scopes[0].module).toBe(root);
  expect(routes[0]?.scopes[1]?.module).toBe(left);
  expect(resolveRoutes(right)[0]?.scopes[0].module).toBe(right);
});

it('uses the same scopes, binding skips and authorization for each mount at inspection and dispatch', async () => {
  const events: string[] = [];
  @Middleware
  class Mark extends MiddlewareWithOptions<{ tag: string }> {
    use(next: Next, opts = middlewareOptions(Mark)) {
      events.push(opts.tag);
      return next();
    }
  }
  const first = Mark.with({ tag: 'first' });
  const second = Mark.with({ tag: 'second' });
  @Middleware
  class Login {
    use(next: Next, req = request()) {
      const role = req.header('role');
      if (role) setUser({ id: 1 }, [role]);
      return next();
    }
  }
  @ErrorHandler
  class Missing {
    onError() {
      return response().status(404).text('missing');
    }
  }
  @Controller('/users')
  @UseMiddleware(first)
  @SkipMiddleware(first)
  class Users {
    @Get('/:id')
    @Authorized(['admin'])
    @UseMiddleware(first)
    find(req = request()) {
      events.push('find');
      return { id: req.pathParam('id') };
    }
    @Get('/all/list')
    @SkipMiddleware(Mark)
    list() {
      return [];
    }
  }
  const users = http({
    path: '/v1',
    controllers: [Users],
    middlewares: [Login],
    errorHandlers: [Missing],
  });
  const api = http({ path: '/api', middlewares: [first, second], children: [users] });
  const app = createApp([http({ children: [api, http({ path: '/other', children: [users] })] })]);
  const routes = resolveRoutes(app.http);
  const route = routes.find((r) => r.fullPath === '/api/v1/users/:id');
  expect(route?.authorization).toEqual({ kind: 'authenticated', roles: ['admin'] });
  expect(route?.scopes.map((s) => s.middlewares)).toEqual([[], [second], [Login]]);
  expect(route?.scopes[2]?.errorHandlers).toEqual([Missing]);
  expect(route?.controllerMiddlewares).toEqual([]);
  expect(route?.methodMiddlewares).toEqual([
    first,
    expect.objectContaining({
      middleware: RoleMiddleware,
      options: ['admin'],
    }),
  ]);
  const runtime = await app.createRuntime();
  onTestFinished(() => runtime.shutdown());
  const get = (prefix: string, role?: string) =>
    runtime.http.request(`${prefix}/v1/users/42`, { headers: role ? { role } : {} });
  expect((await get('/api')).status).toBe(401);
  expect((await get('/api', 'user')).status).toBe(403);
  expect(events).toEqual(['second', 'first', 'second', 'first']);
  events.length = 0;
  const result = await get('/api', 'admin');
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ id: '42' });
  await get('/other', 'admin');
  await runtime.http.request('/api/v1/users/all/list');
  expect(events).toEqual(['second', 'first', 'find', 'first', 'find']);
});

it('keeps literal path characters, params and authorization together', async () => {
  @Controller('/')
  class Paths {
    @Get('/v@2/:id') get(req = request()) {
      return req.pathParam('id');
    }
    @Get('/a|b/:id') @Authorized() secure() {
      return 'secure';
    }
    @Get('/x|y/*') wildcard() {
      return 'matched';
    }
  }
  const runtime = await createApp([http({ controllers: [Paths] })]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  expect(await (await runtime.http.request('/v@2/42')).json()).toBe('42');
  expect((await runtime.http.request('/a|b/42')).status).toBe(401);
  expect(await (await runtime.http.request('/x|y/path')).json()).toBe('matched');
  for (const path of ['/b/42', '/a/42', '/y/path', '/x/path'])
    expect((await runtime.http.request(path)).status).toBe(404);
});

it.each([false, true])(
  'replaces consumed replies without stale headers, wildcard=%s',
  async (wildcard) => {
    class Cors extends CorsConfig {
      override readonly origin = '*';
    }
    @Middleware
    class Replace {
      async use(next: Next) {
        const result = await next();
        expect(await result.response.json()).toEqual({ old: true });
        return response().status(403).json({ denied: true });
      }
    }
    @Controller('/')
    class Page {
      @Get('/page') page() {
        return response()
          .setCookie('session', 'old')
          .header('ETag', 'old')
          .header('Content-Length', '12')
          .json({ old: true });
      }
    }
    @Controller('/')
    class Fallback {
      @Get('/*') missing() {
        return 'fallback';
      }
    }
    const runtime = await createApp(
      [http({ middlewares: [Replace], controllers: wildcard ? [Page, Fallback] : [Page] })],
      { configs: [Cors] },
    ).createRuntime();
    onTestFinished(() => runtime.shutdown());
    const result = await runtime.http.request('/page');
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ denied: true });
    for (const name of ['Content-Length', 'ETag', 'Set-Cookie'])
      expect(result.headers.has(name)).toBe(false);
    expect(result.headers.get('Access-Control-Allow-Origin')).toBe('*');
  },
);

it('observes handled child errors and short circuits before dispatch', async () => {
  const statuses: number[] = [];
  @Middleware
  class Observe {
    async use(next: Next, req = request()) {
      if (req.header('stop')) return response().status(401).text('stop');
      const result = await next();
      statuses.push(result.response.status);
      return result;
    }
  }
  @ErrorHandler
  class Decline {
    onError() {
      return undefined;
    }
  }
  @ErrorHandler
  class Missing {
    onError() {
      return response().status(404).text('missing');
    }
  }
  @Controller('/')
  class Page {
    @Get('/') page() {
      throw new Error('missing');
    }
  }
  const runtime = await createApp([
    http({
      middlewares: [Observe],
      children: [http({ controllers: [Page], errorHandlers: [Decline, Missing] })],
    }),
  ]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const result = await runtime.http.request('/');
  expect(await result.text()).toBe('missing');
  expect(result.status).toBe(404);
  expect((await runtime.http.request('/', { headers: { stop: '1' } })).status).toBe(401);
  expect(statuses).toEqual([404]);
});

const cancel = (res: Response) => res.body?.cancel();
const streamStatus = (mode: string) => (mode === 'throw' || mode === 'invalid' ? 500 : 200);
it.each(['replace', 'throw', 'HEAD', 'cancel', 'wrap', 'invalid'])(
  'manages stream lifetime on %s',
  async (mode) => {
    const aborted = vi.fn();
    const started = vi.fn();
    @Middleware
    class Observe {
      async use(next: Next) {
        const inner = await next();
        if (mode === 'replace') return new Response('replaced');
        if (mode === 'throw') throw new Error('discard');
        return withResponseHeaders(inner, (h) => h.append('Set-Cookie', 'fresh=1'));
      }
    }
    @Controller('/')
    class Page {
      @Get('/') page() {
        const builder =
          mode === 'invalid' ? response().header('bad header', 'invalid') : response();
        return builder.stream(async (writer) => {
          started();
          writer.onAbort(aborted);
          await writer.write('one');
          await writer.write('two');
        });
      }
    }
    const runtime = await createApp([
      http({ controllers: [Page], middlewares: [Observe] }),
    ]).createRuntime();
    onTestFinished(() => runtime.shutdown());
    const result = await runtime.http.request('/', { method: mode === 'HEAD' ? 'HEAD' : 'GET' });
    expect(result.status).toBe(streamStatus(mode));
    if (mode === 'invalid') {
      expect(started).not.toHaveBeenCalled();
      return;
    }
    if (mode === 'wrap') {
      expect(await result.text()).toBe('onetwo');
      expect(result.headers.get('Set-Cookie')).toBe('fresh=1');
      expect(aborted).not.toHaveBeenCalled();
      return;
    }
    if (mode === 'HEAD') expect(result.body).toBeNull();
    if (mode === 'cancel') await cancel(result);
    if (mode === 'replace') expect(await result.text()).toBe('replaced');

    expect(aborted).toHaveBeenCalledOnce();
  },
);

it('keeps downstream cookies, Vary and trace headers across both security defaults', async () => {
  class Cors extends CorsConfig {
    override readonly origin = 'https://example.com';
    override readonly credentials = true;
  }
  @Controller('/')
  class Page {
    @Get('/') page() {
      return response()
        .header('X-Trace', 'abc')
        .header('Vary', 'Accept')
        .setCookie('first', '1')
        .setCookie('second', '2')
        .text('hello');
    }
  }
  const runtime = await createApp([http({ controllers: [Page] })], {
    configs: [Cors],
  }).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const result = await runtime.http.request('/', { headers: { Origin: 'https://example.com' } });
  expect(result.headers.getSetCookie()).toEqual(['first=1; Path=/', 'second=2; Path=/']);
  expect(result.headers.get('X-Trace')).toBe('abc');
  expect(result.headers.get('Vary')).toBe('Accept, Origin');
  expect(result.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
  expect(result.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(await result.text()).toBe('hello');
});

it.each(['sync', 'async'] as const)(
  'preserves thrown results only through pass-through and explicit causes in %s mode',
  async (contextMode) => {
    const failure = new Error('private');
    const observations: HttpExecutionResult[] = [];
    @Middleware
    class Trace {
      async use(next: Next) {
        const result = await next();
        observations.push(result);
        return result;
      }
    }
    @Middleware
    class Transform {
      async use(next: Next, req = request()) {
        const result = await next();
        const mode = req.pathParam('mode');
        if (mode === 'replace') return response().json({ ok: true });
        if (mode === 'cause')
          return response().cause(result).status(503).header('X-New', '1').json({ ok: false });
        return withResponseHeaders(result, (h) => h.set('X-Test', '1'));
      }
    }
    @Middleware
    class Fail {
      use(next: Next, req = request()) {
        if (req.pathParam('mode') === 'middleware') throw failure;
        return next();
      }
    }
    @Controller('/')
    class Page {
      @Get('/:mode') get() {
        throw failure;
      }
    }
    @ErrorHandler
    class Local {
      onError() {
        return response().status(409).text('handled');
      }
    }
    const runtime = await createApp(
      [
        http({
          controllers: [Page],
          middlewares: [Trace, Transform, Fail],
          errorHandlers: [Local],
        }),
      ],
      { contextMode },
    ).createRuntime();
    onTestFinished(() => runtime.shutdown());
    for (const mode of ['middleware', 'controller', 'replace', 'cause']) {
      const res = await runtime.http.request(`/${mode}`);
      expect(await res.text()).not.toContain('private');
      if (mode === 'controller') expect(res.headers.get('X-Test')).toBe('1');
    }
    expect(observations.map((v) => v.kind)).toEqual(['thrown', 'thrown', 'returned', 'returned']);
    expect(observations[0]).toMatchObject({ error: failure, response: { status: 409 } });
    expect(observations[2]).not.toHaveProperty('cause');
    expect(observations[3]).toMatchObject({
      response: { status: 503 },
      cause: { kind: 'thrown', error: failure },
    });
  },
);

it('realizes a shared execution once per runtime across mounts and top-level HTTP features', async () => {
  const realize = vi.fn();
  const execution = { realize };
  const child = { ...http({}), runtimeFeatures: () => [execution] };
  const root = createApp([
    http({
      children: [http({ path: '/a', children: [child] }), http({ path: '/b', children: [child] })],
    }),
    http({ name: 'other', children: [child] }),
  ]);
  expect(realize).not.toHaveBeenCalled();
  const first = await root.createRuntime();
  onTestFinished(() => first.shutdown());
  expect(realize).toHaveBeenCalledOnce();
  const second = await root.createRuntime();
  onTestFinished(() => second.shutdown());
  expect(realize).toHaveBeenCalledTimes(2);
});

it('adds CORS headers to immutable responses when secure headers are skipped', async () => {
  class Cors extends CorsConfig {
    override readonly origin = 'https://example.com';
  }
  @Middleware
  class External {
    use() {
      return fetch('data:text/plain,immutable');
    }
  }
  @Controller('/')
  @SkipMiddleware(SecureHeadersMiddleware)
  class Page {
    @Get('/') show() {
      return 'unused';
    }
  }
  const runtime = await createApp([http({ controllers: [Page], middlewares: [External] })], {
    configs: [Cors],
  }).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const result = await runtime.http.request('/', { headers: { Origin: 'https://example.com' } });
  expect(result.headers.get('Access-Control-Allow-Origin')).toBe('https://example.com');
  expect(result.headers.get('Vary')).toBe('Origin');
  expect(result.headers.has('X-Frame-Options')).toBe(false);
  expect(await result.text()).toBe('immutable');
});

it('preserves a response from another constructor across all HTTP boundaries', async () => {
  const original = Response;
  vi.stubGlobal('Response', class LocalResponse extends original {});
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const foreign = () => new original('foreign', { status: 418, headers: { 'X-Source': 'proxy' } });
  expect(foreign()).not.toBeInstanceOf(Response);

  @Middleware
  class ProxyMiddleware {
    use(next: Next) {
      return request().path() === '/middleware' ? foreign() : next();
    }
  }
  @ErrorHandler
  class ProxyError {
    onError() {
      return foreign();
    }
  }
  @Controller('/')
  class ProxyController {
    @Get('/:source')
    show() {
      if (request().path() === '/error') throw new Error('proxy');
      return foreign();
    }
  }
  const runtime = await createApp([
    http({
      controllers: [ProxyController],
      middlewares: [ProxyMiddleware],
      errorHandlers: [ProxyError],
    }),
  ]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  for (const path of ['/controller', '/middleware', '/error']) {
    const result = await runtime.http.request(path);
    expect(result.status).toBe(418);
    expect(result.headers.get('X-Source')).toBe('proxy');
    expect(await result.text()).toBe('foreign');
  }
  expect(
    withResponseHeaders(foreign(), (headers) => headers.set('X-Test', 'ok')).headers.get('X-Test'),
  ).toBe('ok');
});

it('keeps request failures typed while limiting unhandled exceptions to 500 only in strict modules', async () => {
  @Controller('/')
  class Commands {
    @Post('/body')
    async create(
      req = request({
        '~standard': {
          version: 1,
          vendor: 'test',
          validate: () => ({ issues: [{ message: 'invalid' }] }),
        },
      }),
    ) {
      return await req.body();
    }

    @Get('/conflict')
    conflict() {
      throw new HTTPException(409, {
        res: Response.json({ code: 'CONFLICT' }, { headers: { 'x-test': 'custom' } }),
      });
    }
  }

  const app = await createApp([
    http({
      children: [
        http({ path: '/default', controllers: [Commands] }),
        http({ path: '/strict', controllers: [Commands], errorHandlers: [StrictErrorHandler] }),
      ],
    }),
  ]).createRuntime();
  onTestFinished(() => app.shutdown());
  const fetch = (path: string, init?: RequestInit) =>
    app.http.fetch(new Request(`http://localhost${path}`, init));
  for (const prefix of ['/default', '/strict']) {
    for (const [body, type, status, code] of [
      ['{', 'application/json', 400, 'BAD_REQUEST'],
      ['{}', 'application/json', 400, 'VALIDATION_FAILED'],
      ['text', 'text/plain', 415, 'UNSUPPORTED_MEDIA_TYPE'],
    ] as const) {
      const result = await fetch(`${prefix}/body`, {
        method: 'POST',
        body,
        headers: { 'content-type': type },
      });
      expect(result.status).toBe(status);
      expect(await result.json()).toMatchObject({ code });
    }
  }
  const normal = await fetch('/default/conflict');
  expect(normal.status).toBe(409);
  expect(normal.headers.get('x-test')).toBe('custom');
  expect(await normal.json()).toEqual({ code: 'CONFLICT' });
  const strict = await fetch('/strict/conflict');
  expect(strict.status).toBe(500);
  expect(strict.headers.has('x-test')).toBe(false);
  expect(await strict.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
});
