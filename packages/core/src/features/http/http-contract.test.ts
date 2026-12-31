import { expect, it, onTestFinished, vi } from 'vitest';
import type { HttpStaticCapabilities, Next } from '../../index';
import {
  Authorized,
  Controller,
  CorsConfig,
  collectControllers,
  createApp,
  ErrorHandler,
  Get,
  http,
  Middleware,
  MiddlewareWithOptions,
  middlewareOptions,
  request,
  resolveRoutes,
  response,
  SkipMiddleware,
  setUser,
  UseMiddleware,
  withResponseHeaders,
} from '../../index';
import { fromHonoMiddleware } from './middleware/from-hono-middleware.feature';

it('reads only the requested part of the module tree and rejects cycles on traversal', () => {
  const leaf = http({});
  const read = vi.spyOn(leaf, 'blueprint');
  const root = http({ children: [leaf] }).blueprint();
  expect(root.getControllers()).toEqual([]);
  expect(read).not.toHaveBeenCalled();
  const unused = () => {
    throw new Error('not needed');
  };
  expect(collectControllers({ ...root, getMiddlewares: unused, getErrorHandlers: unused })).toEqual(
    [],
  );
  const cycle: HttpStaticCapabilities = { ...root, getChildren: () => [cycle] };
  expect(() => resolveRoutes(cycle)).toThrow(/Circular HTTP module/);
  expect(() => collectControllers(cycle)).toThrow(/Circular HTTP module/);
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
  expect(route?.methodMiddlewares).toEqual([first]);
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
        expect(await result.json()).toEqual({ old: true });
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

it('isolates Hono adapters around a handled child error and supports short circuits', async () => {
  const statuses: number[] = [];
  const bridge = fromHonoMiddleware(async (c, next) => {
    if (c.req.header('stop')) return c.text('stop', 401);
    c.header('before', 'yes');
    await next();
    statuses.push(c.res.status);
    c.header('after', 'yes');
    return undefined;
  });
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
      middlewares: [bridge, bridge],
      children: [http({ controllers: [Page], errorHandlers: [Decline, Missing] })],
    }),
  ]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const result = await runtime.http.request('/');
  expect(await result.text()).toBe('missing');
  expect(result.headers.get('before')).toBe('yes');
  expect(result.headers.get('after')).toBe('yes');
  expect((await runtime.http.request('/', { headers: { stop: '1' } })).status).toBe(401);
  expect(statuses).toEqual([404, 404]);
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

it.each(['assign', 'json', 'pass'])('isolates downstream headers for Hono %s', async (mode) => {
  const bridge = fromHonoMiddleware(async (c, next) => {
    if (mode === 'pass') {
      c.header('Set-Cookie', 'first=1', { append: true });
      c.header('Set-Cookie', 'second=2', { append: true });
    }
    await next();
    if (mode === 'assign') c.res = new Response('no', { status: 403 });
    if (mode === 'json') return c.json({ error: 1 }, 403);
    return undefined;
  });
  @Controller('/')
  class Page {
    @Get('/') page() {
      return response()
        .header('Set-Cookie', 'session=abc')
        .header('ETag', 'old')
        .header('Content-Length', '5')
        .text('hello');
    }
  }
  const runtime = await createApp([
    http({ controllers: [Page], middlewares: [bridge] }),
  ]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const result = await runtime.http.request('/');
  if (mode === 'pass') {
    expect(result.headers.getSetCookie()).toEqual(['session=abc', 'first=1', 'second=2']);
    expect(await result.text()).toBe('hello');
    return;
  }
  expect(result.status).toBe(403);
  expect(await result.text()).toBe(mode === 'assign' ? 'no' : '{"error":1}');
  for (const name of ['Set-Cookie', 'ETag', 'Content-Length'])
    expect(result.headers.get(name)).toBeNull();
});
