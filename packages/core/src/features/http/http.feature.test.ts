import { Container } from '@needle-di/core';
import { Hono } from 'hono';
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../../app';
import { HttpFeature, http } from './http.feature';
import type { HttpModuleOptions, HttpMountableFeatureModule } from './http.types';
import { CorsConfig } from './middleware/cors/cors.config';
import { CorsMiddleware } from './middleware/cors/cors.middleware';
import { Middleware } from './middleware/middleware.decorator';
import type { Next } from './middleware/middleware.types';
import { SecureHeadersMiddleware } from './middleware/secure-headers/secure-headers.middleware';
import { SkipMiddleware } from './middleware/skip-middleware.decorator';
import { request } from './request/injection';
import { response } from './response';
import { Controller } from './routing/controller.decorator';
import { Get } from './routing/http-method.decorator';

const createRuntime = (container: Container) => ({
  get: async <T extends object>(cls: new (...args: never[]) => T): Promise<T> => container.get(cls),
  registerShutdown: (callback: () => void | Promise<void>) => async () => callback(),
});

@Controller('/')
class TestController {
  @Get('/')
  index() {
    return { ok: true };
  }
}

describe('http feature', () => {
  it.each([
    ['/', '/', false],
    ['/', '/', true],
    ['/api', '/api', false],
    ['/api', '/api/v1', false],
  ] as const)(
    'isolates middleware between siblings at %s and %s (reversed: %s)',
    async (firstPath, secondPath, reversed) => {
      @Middleware
      class Limit {
        use() {
          return response().status(429).json({ code: 'LIMIT' });
        }
      }
      @Controller('/private')
      class Private {
        @Get('/')
        get() {
          return { private: true };
        }
      }
      @Controller('/public')
      class Public {
        @Get('/')
        get() {
          return { public: true };
        }
      }
      const restricted = http({
        path: firstPath,
        middlewares: [Limit],
        children: [http({ controllers: [Private] })],
      });
      const open = http({ path: secondPath, controllers: [Public] });
      const app = createApp([
        http({ children: reversed ? [open, restricted] : [restricted, open] }),
      ]);
      const runtime = await app.createRuntime();
      try {
        const res = await runtime.http.request(`${secondPath === '/' ? '' : secondPath}/public`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ public: true });
        expect(
          (await runtime.http.request(`${firstPath === '/' ? '' : firstPath}/private`)).status,
        ).toBe(429);
      } finally {
        await runtime.shutdown();
      }
    },
  );

  describe('module middleware targets', () => {
    @Middleware
    class Deny {
      use() {
        return response().status(403).json({ code: 'DENIED' });
      }
    }
    @Controller('/')
    class Pages {
      @Get('/profile')
      profile() {
        return { page: 'profile' };
      }
      @Get('/orders/:id')
      order(req = request()) {
        return { page: 'order', id: req.pathParam('id') };
      }
    }
    @Controller('/')
    class CatchAll {
      @Get('/*')
      missing() {
        return response().status(404).json({ code: 'MISSING' });
      }
    }

    it('only protects declared methods and paths, including when fetched standalone', async () => {
      const feature = http({ path: '/mypage', middlewares: [Deny], controllers: [Pages] });
      const runtime = await createApp([feature]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/mypage/profile')).status).toBe(403);
      expect((await runtime.http.request('/mypage/orders/1')).status).toBe(403);
      expect((await runtime.http.request('/mypage/missing')).status).toBe(404);
      expect((await runtime.http.request('/mypage/profile', { method: 'POST' })).status).toBe(404);
      expect((await runtime.http.request('/mypage/profile', { method: 'OPTIONS' })).status).toBe(
        404,
      );
    });

    it('runs each ancestor registration once across overlapping patterns and preserves params', async () => {
      const events: string[] = [];
      @Middleware
      class Audit {
        async use(next: Next) {
          events.push('before');
          await next();
          events.push('after');
          return undefined;
        }
      }
      const leaf = http({ path: '/pages', controllers: [Pages, CatchAll] });
      const middle = http({ path: '/v1', middlewares: [Audit], children: [leaf] });
      const runtime = await createApp([
        http({ middlewares: [Audit], children: [middle] }),
      ]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      const result = await runtime.http.request('/v1/pages/orders/42');
      expect(await result.json()).toEqual({ page: 'order', id: '42' });
      expect(events).toEqual(['before', 'before', 'after', 'after']);
      events.length = 0;
      expect((await runtime.http.request('/v1/unknown')).status).toBe(404);
      expect(events).toEqual([]);
    });

    it('keeps built-in CORS preflight outside route authentication', async () => {
      class Cors extends CorsConfig {
        override readonly origin = '*';
      }
      const runtime = await createApp(
        [http({ middlewares: [Deny], children: [http({ controllers: [Pages] })] })],
        { configs: [Cors] },
      ).createRuntime();
      onTestFinished(() => runtime.shutdown());
      const res = await runtime.http.request('/profile', {
        method: 'OPTIONS',
        headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' },
      });
      expect(res.status).toBe(204);
      expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect((await runtime.http.request('/profile')).status).toBe(403);
    });

    it.each([true, false])(
      'preserves explicit wildcard registration order (first: %s)',
      async (first) => {
        const protectedPages = http({
          path: '/mypage',
          middlewares: [Deny],
          controllers: [CatchAll],
        });
        const open = http({ path: '/mypage', controllers: [Pages] });
        const runtime = await createApp([
          http({ children: first ? [protectedPages, open] : [open, protectedPages] }),
        ]).createRuntime();
        onTestFinished(() => runtime.shutdown());
        expect((await runtime.http.request('/mypage/profile')).status).toBe(first ? 403 : 200);
        expect((await runtime.http.request('/mypage/missing')).status).toBe(403);
        expect((await runtime.http.request('/mypage/missing', { method: 'POST' })).status).toBe(
          404,
        );
      },
    );
  });

  describe('raw Hono mounts', () => {
    @Middleware
    class Limit {
      use() {
        return response().status(429).json({ code: 'LIMIT' });
      }
    }
    const raw = (router: Hono): HttpMountableFeatureModule => ({
      path: '/',
      featureClasses: () => [],
      blueprint: () => ({ getControllers: () => [], getMetadata: () => ({ controllers: [] }) }),
      realize: async () => ({
        router,
        fetch: async (req) => router.fetch(req),
        request: async (input, init) => router.request(input, init),
      }),
    });
    const setup = async (children: HttpMountableFeatureModule[]) =>
      createApp([http({ children })]).createRuntime();
    const open = http({ controllers: [TestController] });
    const limited = http({ controllers: [TestController], middlewares: [Limit] });

    @Controller('/')
    class Exempt {
      @SkipMiddleware(Limit, CorsMiddleware, SecureHeadersMiddleware)
      @Get('/')
      get() {
        return { exempt: true };
      }

      @Get('/protected')
      protectedRoute() {
        return { exempt: false };
      }
    }

    it.each([false, true])('honors endpoint skips through route() wrapping: %s', async (wrap) => {
      const child = http({ path: '/nested', controllers: [Exempt] });
      const mounted: HttpMountableFeatureModule = {
        ...child,
        realize: async (resolver) => {
          const caps = await child.realize(resolver);
          const router = new Hono();
          Reflect.apply(router.route, router, ['/', caps.router]);
          return { ...caps, router };
        },
      };
      const runtime = await setup([
        http({ middlewares: [Limit], children: [wrap ? mounted : child] }),
      ]);
      onTestFinished(() => runtime.shutdown());
      expect(await (await runtime.http.request('/nested')).json()).toEqual({ exempt: true });
      expect((await runtime.http.request('/nested/protected')).status).toBe(429);
    });

    it('applies security headers according to the route that answers after delegation', async () => {
      class Cors extends CorsConfig {
        override readonly origin = '*';
      }
      const router = new Hono();
      router.get('/', async (c, next) => {
        if (c.req.header('delegate')) return next();
        return c.json({ source: 'raw' });
      });
      const runtime = await createApp(
        [http({ children: [raw(router), http({ middlewares: [Limit], controllers: [Exempt] })] })],
        { configs: [Cors] },
      ).createRuntime();
      onTestFinished(() => runtime.shutdown());
      const direct = await runtime.http.request('/');
      expect(direct.headers.get('Access-Control-Allow-Origin')).toBe('*');
      expect(direct.headers.has('X-Content-Type-Options')).toBe(true);
      const delegated = await runtime.http.request('/', { headers: { delegate: 'yes' } });
      expect(await delegated.json()).toEqual({ exempt: true });
      expect(delegated.headers.has('Access-Control-Allow-Origin')).toBe(false);
      expect(delegated.headers.has('X-Content-Type-Options')).toBe(false);
    });

    it.each(['GET', 'ALL'] as const)(
      'protects the first raw %s route even when a sibling matches',
      async (method) => {
        const router = new Hono();
        router.on(method, '/', (c, _next) => c.json({ source: 'raw' }));
        const runtime = await setup([
          http({ middlewares: [Limit], children: [raw(router)] }),
          open,
        ]);
        onTestFinished(() => runtime.shutdown());
        expect((await runtime.http.request('/')).status).toBe(429);
      },
    );

    it('keeps a raw GET public after an unrelated middleware-only sibling', async () => {
      const router = new Hono();
      router.get('/', (c) => c.json({ source: 'raw' }));
      const runtime = await setup([http({ middlewares: [Limit] }), raw(router)]);
      onTestFinished(() => runtime.shutdown());
      expect(await (await runtime.http.request('/')).json()).toEqual({ source: 'raw' });
    });

    it('leaves unrelated ALL handlers and missing paths outside the module', async () => {
      const router = new Hono();
      router.all('/', (c) => c.json({ source: 'raw' }));
      const runtime = await setup([http({ middlewares: [Limit] }), raw(router)]);
      onTestFinished(() => runtime.shutdown());
      expect(await (await runtime.http.request('/')).json()).toEqual({ source: 'raw' });
      expect((await runtime.http.request('/missing')).status).toBe(404);
    });

    it('runs a shared ancestor once when a raw handler delegates to another child', async () => {
      const events: string[] = [];
      @Middleware
      class Shared {
        async use(next: Next) {
          events.push('before');
          await next();
          events.push('after');
          return undefined;
        }
      }
      const router = new Hono();
      router.get('/', async (_c, next) => {
        events.push('raw');
        await next();
      });
      const runtime = await setup([
        http({ middlewares: [Shared], children: [raw(router), limited] }),
      ]);
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/')).status).toBe(429);
      expect(events).toEqual(['before', 'raw', 'after']);
    });

    it('does not borrow the skip policy of a later route for an earlier raw handler', async () => {
      @Controller('/')
      class Public {
        @SkipMiddleware(Limit)
        @Get('/')
        get() {
          return { ok: true };
        }
      }
      const router = new Hono();
      router.get('/', (c) => c.json({ source: 'raw' }));
      const runtime = await setup([
        http({ middlewares: [Limit], children: [raw(router), http({ controllers: [Public] })] }),
      ]);
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/')).status).toBe(429);
    });

    it('isolates overlapping mounts of the same completed router', async () => {
      const child = http({ middlewares: [Limit], controllers: [TestController] });
      const mounted: HttpMountableFeatureModule = {
        ...child,
        realize: async (resolver) => {
          const caps = await child.realize(resolver);
          const router = new Hono();
          Reflect.apply(router.route, router, ['/', caps.router]);
          Reflect.apply(router.route, router, ['/other', caps.router]);
          return { ...caps, router };
        },
      };
      const runtime = await setup([mounted]);
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/other')).status).toBe(429);
    });

    it('keeps separate registrations of the same raw handler independent', async () => {
      const router = new Hono();
      router.get('/', (c) => c.json({ source: 'raw' }));
      const child = raw(router);
      const runtime = await setup([
        http({ path: '/private', middlewares: [Limit], children: [child] }),
        http({ path: '/public', children: [child] }),
      ]);
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/private')).status).toBe(429);
      expect(await (await runtime.http.request('/public')).json()).toEqual({ source: 'raw' });
    });

    it('enters the protected sibling only when the raw route delegates', async () => {
      const router = new Hono();
      router.get('/', async (c, next) => {
        if (c.req.header('delegate')) return next();
        return c.json({ source: 'raw' });
      });
      const runtime = await setup([raw(router), limited]);
      onTestFinished(() => runtime.shutdown());
      expect(await (await runtime.http.request('/')).json()).toEqual({ source: 'raw' });
      expect((await runtime.http.request('/', { headers: { delegate: 'yes' } })).status).toBe(429);
    });
  });

  it('http() returns HttpFeature instance', () => {
    const feature = http({ controllers: [TestController] });

    expect(feature).toBeInstanceOf(HttpFeature);
    expect(feature.key).toBe('http');
  });

  it('infers unnamed http() as the default http namespace', () => {
    expectTypeOf(http({ controllers: [TestController] })).toEqualTypeOf<HttpFeature<'http'>>();
  });

  it('uses the provided name as the feature namespace', () => {
    const feature = http({ name: 'private' as const, controllers: [TestController] });

    expect(feature.key).toBe('private');
    expectTypeOf(feature).toEqualTypeOf<HttpFeature<'private'>>();
  });

  it('accepts the public options type without a name', () => {
    const options: HttpModuleOptions = { controllers: [TestController] };
    const feature = http(options);

    expectTypeOf(feature).toEqualTypeOf<HttpFeature<'http'>>();
    expect(feature.key).toBe('http');
    expect(feature.blueprint().getControllers()).toEqual([TestController]);
  });

  it('includes the default namespace when the options name is optional', () => {
    const namedOptions: HttpModuleOptions<'public'> = {
      name: 'public',
      controllers: [TestController],
    };
    const unnamedOptions: HttpModuleOptions<'public'> = { controllers: [] };
    const named = http(namedOptions);
    const unnamed = http(unnamedOptions);

    expectTypeOf(named).toEqualTypeOf<HttpFeature<'public' | 'http'>>();
    expectTypeOf(unnamed).toEqualTypeOf<HttpFeature<'public' | 'http'>>();
    expect(named.key).toBe('public');
    expect(unnamed.key).toBe('http');
  });

  it('keeps feature methods callable when destructured', () => {
    const feature = http({ controllers: [TestController] });
    const { blueprint } = feature;

    expect(blueprint().getControllers()).toEqual([TestController]);
  });

  it('createApp([http(...)]) exposes http capabilities in types', async () => {
    const app = createApp([http({ controllers: [TestController] })]);
    const readyApp = await app.createRuntime();

    expectTypeOf(readyApp.http.fetch).toEqualTypeOf<(request: Request) => Promise<Response>>();

    await readyApp.shutdown();
  });

  it('returns HttpFeature entries by feature class', async () => {
    const app = createApp([http({ controllers: [TestController] })]);
    const readyApp = await app.createRuntime();
    expect(readyApp.hasFeature(HttpFeature)).toBe(true);

    const entries = readyApp.getFeatureEntries(HttpFeature);
    expect(entries).toHaveLength(1);
    expect(entries[0]?.key).toBe('http');
    expectTypeOf(entries[0]?.capabilities.fetch).toEqualTypeOf<
      ((request: Request) => Promise<Response>) | undefined
    >();

    await readyApp.shutdown();
  });

  it('supports multiple HttpFeature instances with distinct namespaces', async () => {
    @Controller('/')
    class PublicController {
      @Get('/public')
      getPublic() {
        return { scope: 'public' };
      }
    }

    @Controller('/')
    class PrivateController {
      @Get('/private')
      getPrivate() {
        return { scope: 'private' };
      }
    }

    const app = createApp([
      http({ controllers: [PublicController] }),
      http({ name: 'private' as const, controllers: [PrivateController] }),
    ]);
    const readyApp = await app.createRuntime();

    expectTypeOf(readyApp.http.fetch).toEqualTypeOf<(request: Request) => Promise<Response>>();
    expectTypeOf(readyApp.private.fetch).toEqualTypeOf<(request: Request) => Promise<Response>>();
    expect(readyApp.getFeatureEntries(HttpFeature).map((entry) => entry.key)).toEqual([
      'http',
      'private',
    ]);

    expect((await readyApp.http.request('/public')).status).toBe(200);
    expect((await readyApp.http.request('/private')).status).toBe(404);
    expect((await readyApp.private.request('/private')).status).toBe(200);
    expect((await readyApp.private.request('/public')).status).toBe(404);

    await readyApp.shutdown();
  });

  it('keeps shutdown callbacks isolated when one definition creates multiple runtimes', async () => {
    const feature = http({ controllers: [] });
    const app = createApp([feature]);
    const first = await app.createRuntime();
    const second = await app.createRuntime();
    const firstShutdown = vi.fn();
    const secondShutdown = vi.fn();
    first.registerShutdown(firstShutdown);
    second.registerShutdown(secondShutdown);

    await first.shutdown();

    expect(firstShutdown).toHaveBeenCalledOnce();
    expect(secondShutdown).not.toHaveBeenCalled();

    await second.shutdown();
    expect(secondShutdown).toHaveBeenCalledOnce();
  });

  it('rejects duplicate resolved HTTP namespaces', () => {
    expect(() => createApp([http({ controllers: [] }), http({ controllers: [] })])).toThrow(
      /Duplicate feature namespace: http/,
    );
  });

  it('returns a ConfiguredFeature with key "http"', () => {
    const feature = http({ controllers: [TestController] });
    expect(feature.key).toBe('http');
    expect(feature.featureClasses()).toEqual([TestController]);
    expect(typeof feature.realize).toBe('function');
    expect(typeof feature.blueprint).toBe('function');
  });

  it('blueprint returns getControllers and getMetadata', () => {
    const feature = http({ controllers: [TestController] });
    const caps = feature.blueprint();
    expect(typeof caps.getControllers).toBe('function');
    expect(typeof caps.getMetadata).toBe('function');
    expect(caps.getControllers()).toEqual([TestController]);
  });

  it('composes static controller metadata from nested http modules', () => {
    @Controller('/')
    class ApiController {
      @Get('/health')
      health() {
        return { ok: true };
      }
    }

    const app = createApp([
      http({
        path: '/api',
        children: [
          http({
            path: '/v1',
            controllers: [ApiController],
          }),
        ],
      }),
    ]);

    expect(
      app.http.getMetadata().controllers.map((controller) => controller.routes[0]?.fullPath),
    ).toEqual(['/api/v1/health']);
  });

  it('realize returns fetch and request', async () => {
    const feature = http({ controllers: [TestController] });
    const container = new Container();
    const caps = await feature.realize(createRuntime(container));
    expect(typeof caps.fetch).toBe('function');
    expect(typeof caps.request).toBe('function');
  });

  it('caps.request handles HTTP requests', async () => {
    const feature = http({ controllers: [TestController] });
    const container = new Container();
    const caps = await feature.realize(createRuntime(container));

    const res = await caps.request('/');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('mounts nested http feature modules through the same lifecycle', async () => {
    @Controller('/')
    class ApiController {
      @Get('/health')
      health() {
        return { ok: true };
      }
    }

    const app = createApp([
      http({
        path: '/api',
        children: [
          http({
            path: '/v1',
            controllers: [ApiController],
          }),
        ],
      }),
    ]);

    const runtime = await app.createRuntime();
    const response = await runtime.http.request('/api/v1/health');

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });
});

describe('globalMiddlewares', () => {
  it('returns the middlewares passed to http() options', () => {
    class M1 {
      async use(next: Next): Promise<Response | undefined> {
        await next();
        return undefined;
      }
    }
    const feature = http({ controllers: [], middlewares: [M1] });
    expect(feature.globalMiddlewares()).toEqual([M1]);
  });

  it('returns an empty array when no middlewares option is given', () => {
    const feature = http({ controllers: [] });
    expect(feature.globalMiddlewares()).toEqual([]);
  });
});
