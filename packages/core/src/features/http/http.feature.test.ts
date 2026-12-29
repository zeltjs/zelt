import { Container } from '@needle-di/core';
import { createMethodDecorator } from '@zeltjs/decorator-metadata';
import { Hono } from 'hono';
import { describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../../app';
import { HttpFeature, http } from './http.feature';
import type { HttpModuleOptions, HttpMountableFeatureModule } from './http.types';
import { MiddlewareWithOptions } from './middleware';
import { Authorized } from './middleware/auth/authorized.decorator';
import { CorsConfig } from './middleware/cors/cors.config';
import { Middleware } from './middleware/middleware.decorator';
import type { Next } from './middleware/middleware.types';
import { SkipMiddleware } from './middleware/skip-middleware.decorator';
import { UseMiddleware } from './middleware/use-middleware.decorator';
import { middlewareOptions, middlewareValue, request } from './request/injection';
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
      const { controllers } = app.http.getMetadata();
      expect(controllers.find((c) => c.controller === Private)?.routes).toMatchObject([
        { middlewares: [Limit] },
      ]);
      expect(controllers.find((c) => c.controller === Public)?.routes).toMatchObject([
        { middlewares: [] },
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

    it('matches a fallback leaf only after the protected concrete routes', async () => {
      const runtime = await createApp([
        http({
          path: '/mypage',
          children: [http({ controllers: [Pages] }), http({ controllers: [CatchAll] })],
        }),
      ]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      const page = await runtime.http.request('/mypage/profile');
      expect(await page.json()).toEqual({ page: 'profile' });
      const missing = await runtime.http.request('/mypage/missing');
      expect(missing.status).toBe(404);
      expect(await missing.json()).toEqual({ code: 'MISSING' });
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

  describe('module composition', () => {
    @Middleware
    class Limit {
      use() {
        return response().status(429).json({ code: 'LIMIT' });
      }
    }

    it('does not expose sibling requests to passing middleware, including an empty module', async () => {
      const seen: string[] = [];
      @Middleware
      class Audit {
        async use(next: Next) {
          seen.push('entered');
          await next();
          seen.push('returned');
          return undefined;
        }
      }
      const shared = http({ controllers: [TestController] });
      const runtime = await createApp([
        http({
          children: [
            http({ middlewares: [Audit] }),
            http({ path: '/private', middlewares: [Audit], children: [shared] }),
            http({ path: '/public', children: [shared] }),
          ],
        }),
      ]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      expect(await (await runtime.http.request('/public')).json()).toEqual({ ok: true });
      expect(seen).toEqual([]);
      expect((await runtime.http.request('/private')).status).toBe(200);
      expect(seen).toEqual(['entered', 'returned']);
    });

    it('keeps a child usable alone and applies parent middleware only to its mounted copy', async () => {
      const child = http({ path: '/nested', controllers: [TestController] });
      const caps = await child.realize(createRuntime(new Container()));
      const mounted: HttpMountableFeatureModule = { ...child, realize: async () => caps };
      const runtime = await createApp([
        http({ path: '/parent', middlewares: [Limit], children: [mounted] }),
      ]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/parent/nested')).status).toBe(429);
      expect((await caps.router.fetch(new Request('http://localhost/nested'))).status).toBe(200);
    });

    it('preserves inherited exclusions on string and symbol methods through a delegated feature', async () => {
      const method = Symbol('exempt');
      @Controller('/')
      class Pages {
        @SkipMiddleware(Limit)
        @Get('/symbol')
        [method]() {
          return { ok: true };
        }
        @SkipMiddleware(Limit)
        @Get('/public')
        open() {
          return { ok: true };
        }
        @Get('/private')
        protectedPage() {
          return { ok: false };
        }
      }
      const child = http({ path: '/nested', controllers: [Pages] });
      const delegated: HttpMountableFeatureModule = {
        path: child.path,
        featureClasses: child.featureClasses,
        blueprint: child.blueprint,
        realize: (resolver) => child.realize(resolver),
      };
      const app = createApp([http({ middlewares: [Limit], children: [delegated] })]);
      const pages = app.http.getMetadata().controllers[0];
      expect(pages?.symbolRoutes).toMatchObject([
        { methodName: method, fullPath: '/nested/symbol', middlewares: [] },
      ]);
      expect(pages?.routes.map((route) => route.methodName)).toEqual(['open', 'protectedPage']);
      const runtime = await app.createRuntime();
      onTestFinished(() => runtime.shutdown());
      for (const path of ['/nested/public', '/nested/symbol']) {
        expect(await (await runtime.http.request(path)).json()).toEqual({ ok: true });
      }
      expect((await runtime.http.request('/nested/private')).status).toBe(429);
    });

    it('keeps mounted middleware consistent when the original options array changes', async () => {
      const middlewares = [Limit];
      const child = http({ controllers: [TestController], middlewares });
      const app = createApp([http({ children: [child] })]);
      middlewares.length = 0;
      expect(app.http.getMetadata().controllers[0]?.routes[0]?.middlewares).toEqual([Limit]);
      const runtime = await app.createRuntime();
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/')).status).toBe(429);
    });

    it('does not borrow the exclusion of a later overlapping controller', async () => {
      @Controller('/')
      class Public {
        @SkipMiddleware(Limit)
        @Get('/')
        get() {
          return { ok: true };
        }
      }
      const runtime = await createApp([
        http({
          middlewares: [Limit],
          children: [http({ controllers: [TestController] }), http({ controllers: [Public] })],
        }),
      ]).createRuntime();
      onTestFinished(() => runtime.shutdown());
      expect((await runtime.http.request('/')).status).toBe(429);
    });

    it('rejects a child that would intercept a sibling with a missing route', async () => {
      const child = http({ controllers: [TestController] });
      const empty = http({});
      const inconsistent: HttpMountableFeatureModule = { ...child, realize: empty.realize };
      const app = createApp([
        http({ children: [http({ middlewares: [Limit], children: [inconsistent] }), child] }),
      ]);
      await expect(app.createRuntime()).rejects.toThrow(/missing.*GET/i);
    });

    it.each(['GET', 'ALL'])(
      'rejects an undeclared %s endpoint during composition',
      async (method) => {
        const declared = http({ controllers: [TestController] });
        const inconsistent: HttpMountableFeatureModule = {
          ...declared,
          realize: async (resolver) => {
            const caps = await declared.realize(resolver);
            const router = new Hono();
            Reflect.apply(router.route, router, ['/', caps.router]);
            router.on(method, '/extra/*', (c) => c.text('undeclared'));
            return { ...caps, router };
          },
        };
        const app = createApp([http({ middlewares: [Limit], children: [inconsistent] })]);
        await expect(app.createRuntime()).rejects.toThrow(/undeclared.*\/extra/i);
      },
    );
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

describe('route policies', () => {
  it('keeps instance authorization when a decorated static method has the same name', async () => {
    class Base {
      @createMethodDecorator({ decorator: 'Other' })
      static list() {}

      @Get('/health')
      health() {
        return { ok: true };
      }
    }
    @Controller('/items')
    class Items extends Base {
      @Authorized(['admin'])
      @Get('/')
      list() {
        return { private: true };
      }
    }
    const app = createApp([http({ children: [http({ controllers: [Items] })] })]);
    expect(app.http.getMetadata().controllers[0]?.routes).toMatchObject([
      { fullPath: '/items', authorizedRoles: ['admin'] },
      { fullPath: '/items/health' },
    ]);
    const runtime = await app.createRuntime();
    onTestFinished(() => runtime.shutdown());
    expect((await runtime.http.request('/items')).status).toBe(401);
    expect((await runtime.http.request('/items/health')).status).toBe(200);
  });

  it('skips only the declared bindings in both the blueprint and the request', async () => {
    const applied: string[] = [];
    @Middleware
    class Limit extends MiddlewareWithOptions<{ tag: string }> {
      async use(next: Next<string>, options = middlewareOptions(Limit)) {
        applied.push(options.tag);
        await next(options.tag);
        return undefined;
      }
    }
    const invalid = () => {
      // @ts-expect-error A bare class cannot identify a configured binding.
      SkipMiddleware(Limit);
      // @ts-expect-error Only a binding can identify the value from a configured registration.
      middlewareValue(Limit);
      // @ts-expect-error Each skip target must be a valid registration.
      SkipMiddleware(Limit.with({ tag: 'other' }), Limit);
      // @ts-expect-error Module registration also requires the options.
      http({ middlewares: [Limit] });
    };
    expectTypeOf(invalid).toBeFunction();
    const outer = Limit.with({ tag: 'outer' });
    const local = Limit.with({ tag: 'local' });
    const other = Limit.with({ tag: 'other' });
    const sameOptions = Limit.with({ tag: 'other' });

    @Controller('/')
    @SkipMiddleware(outer)
    @UseMiddleware(local)
    class Items {
      @Get('/')
      @SkipMiddleware(local, other)
      @UseMiddleware(sameOptions)
      @UseMiddleware(other)
      list(tag = middlewareValue(sameOptions)) {
        return { tag };
      }
    }
    const app = createApp([
      http({
        middlewares: [outer],
        children: [http({ controllers: [Items] })],
      }),
    ]);
    const inputs = app.http.getMetadata().controllers[0]?.routes[0]?.middlewares;
    expect(inputs).toHaveLength(1);
    expect(inputs?.[0]).toBe(sameOptions);
    const runtime = await app.createRuntime();
    onTestFinished(() => runtime.shutdown());
    const result = await runtime.http.request('/');
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ tag: 'other' });
    expect(applied).toEqual(['other']);
  });

  it('lists applicable middleware in request order and error handlers in bubbling order', () => {
    class Outer {
      use() {
        return undefined;
      }
    }
    class Inner {
      use() {
        return undefined;
      }
    }
    class Local {
      use() {
        return undefined;
      }
    }
    class ParentError {
      onError() {
        return undefined;
      }
    }
    class ChildError {
      onError() {
        return undefined;
      }
    }
    @Controller('/items')
    @UseMiddleware(Local)
    @SkipMiddleware(Inner)
    class Items {
      @Get('/')
      @SkipMiddleware(Outer)
      @UseMiddleware(Inner)
      @Authorized(['admin'])
      list() {
        return [];
      }
    }
    const child = http({ controllers: [Items], middlewares: [Inner], errorHandlers: [ChildError] });
    const sibling = http({ controllers: [TestController], middlewares: [Local] });
    const parent = http({
      children: [child, sibling],
      middlewares: [Outer],
      errorHandlers: [ParentError],
    });
    expect(parent.blueprint().getMetadata().controllers).toMatchObject([
      {
        routes: [
          {
            middlewares: [Local, Inner],
            authorizedRoles: ['admin'],
            errorHandlers: [ChildError, ParentError],
          },
        ],
      },
      { routes: [{ middlewares: [Outer, Local], errorHandlers: [ParentError] }] },
    ]);
    expect(child.blueprint().getMetadata().controllers[0]?.routes[0]?.errorHandlers).toEqual([
      ChildError,
    ]);
  });
});
