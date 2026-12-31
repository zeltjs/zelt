import { describe, expect, expectTypeOf, it } from 'vitest';
import { createApp } from '../../../../app';
import {
  runInContext,
  ZeltContextNotAvailableError,
  ZeltMiddlewareValueUnavailableError,
} from '../../../../kernel';
import { http } from '../../http.feature';
import { MiddlewareWithOptions } from '../../middleware';
import { Middleware } from '../../middleware/middleware.decorator';
import type { Next } from '../../middleware/middleware.types';
import { UseMiddleware } from '../../middleware/use-middleware.decorator';
import { Controller } from '../../routing/controller.decorator';
import { Get } from '../../routing/http-method.decorator';
import type { MiddlewareValueOf } from './middleware-value.lib';
import { middlewareValue } from './middleware-value.lib';

describe('middlewareValue', () => {
  it('reads the value a middleware passed to next() from the handler', async () => {
    @Middleware
    class GreetingMiddleware {
      async use(next: Next<string>): Promise<Response> {
        return next('hello');
      }
    }

    @Controller('/greet')
    @UseMiddleware(GreetingMiddleware)
    class GreetController {
      @Get('/')
      get() {
        return { greeting: middlewareValue(GreetingMiddleware) };
      }
    }

    const app = createApp([http({ controllers: [GreetController] })]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/greet/');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ greeting: 'hello' });
  });

  it("lets a downstream middleware read an upstream middleware's value via middlewareValue()", async () => {
    const seenByDownstream: number[] = [];

    @Middleware
    class UpstreamMiddleware {
      async use(next: Next<number>): Promise<Response> {
        return next(42);
      }
    }

    @Middleware
    class DownstreamMiddleware {
      async use(next: Next): Promise<Response> {
        seenByDownstream.push(middlewareValue(UpstreamMiddleware));
        return next();
      }
    }

    @Controller('/chain')
    class ChainController {
      @Get('/')
      get() {
        return { ok: true };
      }
    }

    const app = createApp([
      http({
        controllers: [ChainController],
        middlewares: [UpstreamMiddleware, DownstreamMiddleware],
      }),
    ]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/chain/');
    expect(res.status).toBe(200);
    expect(seenByDownstream).toEqual([42]);
  });

  it('does not record a value when next() is called with no arguments', async () => {
    @Middleware
    class VoidMiddleware {
      async use(next: Next): Promise<Response> {
        return next();
      }
    }

    @Controller('/void')
    @UseMiddleware(VoidMiddleware)
    class VoidController {
      @Get('/')
      get() {
        expect(() => middlewareValue(VoidMiddleware)).toThrow(ZeltMiddlewareValueUnavailableError);
        return { ok: true };
      }
    }

    const app = createApp([http({ controllers: [VoidController] })]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/void/');
    expect(res.status).toBe(200);
  });

  it('reads the value a bound (MiddlewareWithOptions) middleware passed to next(), via the shared binding', async () => {
    type AuthOptions = { role: string };

    @Middleware
    class UserAuthMiddleware extends MiddlewareWithOptions<AuthOptions> {
      async use(next: Next<{ id: number; role: string }>): Promise<Response> {
        return next({ id: 1, role: 'admin' });
      }
    }

    const adminAuth = UserAuthMiddleware.with({ role: 'admin' });

    @Controller('/admin')
    class AdminController {
      @Get('/')
      get() {
        const admin = middlewareValue(adminAuth);
        return { id: admin.id, role: admin.role };
      }
    }

    const app = createApp([http({ controllers: [AdminController], middlewares: [adminAuth] })]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/admin/');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 1, role: 'admin' });
  });

  it('throws when middlewareValue() is given a different .with() call than the one applied to the route, even with identical options', async () => {
    type AuthOptions = { role: string };

    @Middleware
    class UserAuthMiddleware extends MiddlewareWithOptions<AuthOptions> {
      async use(next: Next<{ id: number; role: string }>): Promise<Response> {
        return next({ id: 1, role: 'admin' });
      }
    }

    const applied = UserAuthMiddleware.with({ role: 'admin' });
    const unapplied = UserAuthMiddleware.with({ role: 'admin' });

    @Controller('/admin-mismatch')
    class AdminController {
      @Get('/')
      get() {
        expect(() => middlewareValue(unapplied)).toThrow(ZeltMiddlewareValueUnavailableError);
        return { ok: true };
      }
    }

    const app = createApp([http({ controllers: [AdminController], middlewares: [applied] })]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/admin-mismatch/');
    expect(res.status).toBe(200);
  });

  it('throws a named error with a resolution hint when the middleware has not run for this route', () => {
    @Middleware
    class UnappliedMiddleware {
      async use(next: Next<string>): Promise<Response> {
        return next('x');
      }
    }

    runInContext(() => {
      expect(() => middlewareValue(UnappliedMiddleware)).toThrow(
        ZeltMiddlewareValueUnavailableError,
      );
      expect(() => middlewareValue(UnappliedMiddleware)).toThrow(/UnappliedMiddleware/);
      expect(() => middlewareValue(UnappliedMiddleware)).toThrow(/@UseMiddleware/);
    });
  });

  it('throws ZeltContextNotAvailableError when called outside entry execution', () => {
    @Middleware
    class SomeMiddleware {
      async use(next: Next<string>): Promise<Response> {
        return next('x');
      }
    }

    expect(() => middlewareValue(SomeMiddleware)).toThrow(ZeltContextNotAvailableError);
  });

  it('infers the value type from a middleware exposing Next<T>', () => {
    class _TypedMiddleware {
      async use(next: Next<{ id: number }>): Promise<Response> {
        return next({ id: 1 });
      }
    }

    expectTypeOf<MiddlewareValueOf<InstanceType<typeof _TypedMiddleware>>>().toEqualTypeOf<{
      id: number;
    }>();
  });

  it('resolves to never for a middleware using the value-less Next', () => {
    class _VoidMiddleware {
      async use(next: Next): Promise<Response> {
        return next();
      }
    }

    expectTypeOf<MiddlewareValueOf<InstanceType<typeof _VoidMiddleware>>>().toBeNever();
  });

  it('treats Next<undefined> as a value contract, not as the value-less Next', () => {
    class _ExplicitUndefinedMiddleware {
      async use(next: Next<undefined>): Promise<Response> {
        return next(undefined);
      }
    }

    expectTypeOf<
      MiddlewareValueOf<InstanceType<typeof _ExplicitUndefinedMiddleware>>
    >().toEqualTypeOf<undefined>();
  });

  it('records an explicit undefined passed to next() and exposes it via middlewareValue()', async () => {
    let readValue: unknown = 'not-read';

    @Middleware
    class ExplicitUndefinedMiddleware {
      async use(next: Next<undefined>): Promise<Response> {
        return next(undefined);
      }
    }

    @Controller('/explicit-undefined')
    @UseMiddleware(ExplicitUndefinedMiddleware)
    class ExplicitUndefinedController {
      @Get('/')
      get() {
        readValue = middlewareValue(ExplicitUndefinedMiddleware);
        return { ok: true };
      }
    }

    const app = createApp([http({ controllers: [ExplicitUndefinedController] })]);
    const readyApp = await app.createRuntime();

    const res = await readyApp.http.request('/explicit-undefined/');
    expect(res.status).toBe(200);
    expect(readValue).toBeUndefined();
  });
});
