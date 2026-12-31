import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../app';
import { HTTPException, LifecycleManager, ZeltRouteConfigurationError } from '../../../kernel';
import { http } from '../http.feature';
import { request } from '../request/injection';
import { Controller } from './controller.decorator';
import { Get, Post } from './http-method.decorator';

import { buildRoutes, joinPath, resolveRoutes } from './index';

describe('joinPath', () => {
  it.each([
    ['/users', '/:id', '/users/:id'],
    ['/users/', '/:id', '/users/:id'],
    ['/users', ':id', '/users/:id'],
    ['/', '/', '/'],
    ['/users', '', '/users'],
    ['', '/foo', '/foo'],
  ])('joins %s + %s -> %s', (a, b, expected) => {
    expect(joinPath(a, b)).toBe(expected);
  });
});

describe('resolveRoutes', () => {
  it('flattens controller routes with full paths', () => {
    @Controller('/users')
    class UserController {
      @Get('/:id')
      show() {}
      @Post('/')
      create() {}
    }

    const routes = resolveRoutes(http({ controllers: [UserController] }).blueprint());
    expect(routes).toHaveLength(2);
    expect(routes[0]).toMatchObject({
      method: 'GET',
      fullPath: '/users/:id',
      methodName: 'show',
      controller: UserController,
    });
    expect(routes[1]).toMatchObject({
      method: 'POST',
      fullPath: '/users',
      methodName: 'create',
    });
  });

  it('throws when a controller is missing @Controller', () => {
    class NoDecorator {
      @Get('/')
      list() {}
    }
    expect(() => http({ controllers: [NoDecorator] })).toThrow(/missing @Controller/);
  });
});

describe('buildRoutes controller return contract', () => {
  it('rejects a native Response instead of treating it as JSON data', async () => {
    @Controller('/passthrough')
    class PassthroughController {
      // @ts-expect-error Native Responses are not a supported controller return contract.
      @Get('/teapot')
      teapot() {
        return new Response('I am a teapot', { status: 418, headers: { 'X-Custom': 'yes' } });
      }
    }

    const app = createApp([http({ controllers: [PassthroughController] })]);
    const readyApp = await app.createRuntime();
    const res = await readyApp.http.fetch(new Request('http://localhost/passthrough/teapot'));
    expect(res.status).toBe(500);
    expect(res.headers.get('X-Custom')).toBeNull();
    expect(await res.json()).toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('buildRoutes request and handler contracts', () => {
  it('resolves lazily, retries failures, and shares one controller across routes', async () => {
    @Controller('/shared')
    class SharedController {
      count = 0;

      @Get('/first')
      first() {
        return { count: ++this.count };
      }

      @Get('/second')
      second() {
        return { count: ++this.count };
      }
    }

    let resolutions = 0;
    const lifecycle = new LifecycleManager();
    const startup = vi.spyOn(lifecycle, 'startupPending');
    const hono = new Hono();
    hono.onError(() => new Response('resolution failed', { status: 500 }));
    buildRoutes({
      hono,
      routes: resolveRoutes(http({ controllers: [SharedController] }).blueprint()),
      resolver: {
        get: (cls) => {
          resolutions++;
          if (resolutions === 1) throw new Error('resolution failed');
          return new cls();
        },
      },
      lifecycle,
    });

    expect(resolutions).toBe(0);
    expect((await hono.request('/shared/first')).status).toBe(500);
    expect(await (await hono.request('/shared/first')).json()).toEqual({ count: 1 });
    expect(await (await hono.request('/shared/second')).json()).toEqual({ count: 2 });
    expect(await (await hono.request('/shared/first')).json()).toEqual({ count: 3 });
    expect(resolutions).toBe(2);
    expect(startup).toHaveBeenCalledTimes(3);
  });

  it('looks up changed controller methods on each request and preserves this', async () => {
    @Controller('/dynamic')
    class DynamicController {
      count = 0;

      @Get('/')
      show() {
        return { count: ++this.count };
      }
    }

    const hono = new Hono();
    const errors: Error[] = [];
    hono.onError((error) => {
      errors.push(error);
      return new Response('invalid route', { status: 500 });
    });
    buildRoutes({
      hono,
      routes: resolveRoutes(http({ controllers: [DynamicController] }).blueprint()),
      resolver: { get: (cls) => new cls() },
      lifecycle: new LifecycleManager(),
    });

    expect(await (await hono.request('/dynamic')).json()).toEqual({ count: 1 });
    Reflect.set(DynamicController.prototype, 'show', function (this: DynamicController) {
      this.count += 2;
      return { count: this.count };
    });
    expect(await (await hono.request('/dynamic')).json()).toEqual({ count: 3 });
    Reflect.set(DynamicController.prototype, 'show', undefined);
    expect((await hono.request('/dynamic')).status).toBe(500);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(ZeltRouteConfigurationError);
  });

  it('isolates body and path params in concurrent requests without router bootstrap', async () => {
    @Controller('/isolated')
    class IsolatedController {
      @Post('/:id')
      async echo() {
        const before = request().pathParam('id');
        const body = await request().body();
        await Promise.resolve();
        return { before, after: request().pathParam('id'), body };
      }
    }

    const hono = new Hono();
    buildRoutes({
      hono,
      routes: resolveRoutes(http({ controllers: [IsolatedController] }).blueprint()),
      resolver: { get: (cls) => new cls() },
      lifecycle: new LifecycleManager(),
    });
    const responses = await Promise.all([
      hono.request('/isolated/first', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"value":"A"}',
      }),
      hono.request('/isolated/second', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"value":"B"}',
      }),
    ]);
    expect(await responses[0].json()).toEqual({
      before: 'first',
      after: 'first',
      body: { value: 'A' },
    });
    expect(await responses[1].json()).toEqual({
      before: 'second',
      after: 'second',
      body: { value: 'B' },
    });
  });
});

describe('parseRequestBody — malformed body handling', () => {
  @Controller('/body')
  class BodyController {
    @Post('/json')
    async json(req = request()) {
      return { received: await req.body() };
    }
  }

  const app = createApp([http({ controllers: [BodyController] })]);
  const ready = app.createRuntime();

  it('returns 400 JSON for malformed JSON', async () => {
    const readyApp = await ready;
    const res = await readyApp.http.fetch(
      new Request('http://localhost/body/json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{ invalid json }',
      }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toContain('application/json');
    const json = (await res.json()) as { code: string; message: string };
    expect(json.code).toBe('BAD_REQUEST');
    expect(json.message).toMatch(/Invalid JSON/);
  });

  it('returns 200 for valid JSON', async () => {
    const readyApp = await ready;
    const res = await readyApp.http.fetch(
      new Request('http://localhost/body/json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ foo: 'bar' }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { received?: { foo: string } };
    expect(json.received).toEqual({ foo: 'bar' });
  });
});

describe('route-builder — error path integration', () => {
  @Controller('/err')
  class ErrController {
    @Get('/not-found')
    nf() {
      throw new HTTPException(404, {
        res: Response.json({ code: 'NOT_FOUND', message: 'gone' }, { status: 404 }),
      });
    }

    @Get('/teapot')
    tp() {
      throw new HTTPException(418, {
        res: Response.json({ shape: 'teapot' }, { status: 418 }),
      });
    }
  }

  const app = createApp([http({ controllers: [ErrController] })]);
  const ready = app.createRuntime();

  it('serializes HTTPException to status + custom body via getResponse()', async () => {
    const readyApp = await ready;
    const res = await readyApp.http.fetch(new Request('http://localhost/err/not-found'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: 'NOT_FOUND', message: 'gone' });
  });

  it('passes through user-provided res override via getResponse()', async () => {
    const readyApp = await ready;
    const res = await readyApp.http.fetch(new Request('http://localhost/err/teapot'));
    expect(res.status).toBe(418);
    expect(await res.json()).toEqual({ shape: 'teapot' });
  });
});
