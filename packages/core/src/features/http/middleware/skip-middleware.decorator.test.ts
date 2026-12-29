import { describe, expect, it } from 'vitest';
import { controllerPolicies } from '../routing';
import { Controller } from '../routing/controller.decorator';
import { Get } from '../routing/http-method.decorator';
import type { MiddlewareInstance } from './middleware.types';
import { SkipMiddleware } from './skip-middleware.decorator';

class AuthMiddleware implements MiddlewareInstance {
  async use(next: () => Promise<void>) {
    await next();
    return undefined;
  }
}

class LoggingMiddleware implements MiddlewareInstance {
  async use(next: () => Promise<void>) {
    await next();
    return undefined;
  }
}

describe('@SkipMiddleware', () => {
  it('registers skipped middlewares on controller metadata', () => {
    @SkipMiddleware(AuthMiddleware)
    @Controller('/test')
    class TestController {
      @Get('/')
      handler() {
        return {};
      }
    }

    expect(controllerPolicies(TestController)('handler').skipped.classLevel).toEqual(
      new Set([AuthMiddleware]),
    );
  });

  it('registers skipped middlewares on method metadata', () => {
    @Controller('/test')
    class TestController {
      @SkipMiddleware(AuthMiddleware)
      @Get('/')
      publicHandler() {
        return {};
      }
    }

    expect(controllerPolicies(TestController)('publicHandler').skipped.methodLevel).toEqual(
      new Set([AuthMiddleware]),
    );
  });

  it('registers multiple skipped middlewares', () => {
    @Controller('/test')
    class TestController {
      @SkipMiddleware(AuthMiddleware, LoggingMiddleware)
      @Get('/')
      handler() {
        return {};
      }
    }

    expect(controllerPolicies(TestController)('handler').skipped.methodLevel).toEqual(
      new Set([AuthMiddleware, LoggingMiddleware]),
    );
  });

  it('throws when applied to static method', () => {
    expect(() => {
      @Controller('/test')
      class TestController {
        @SkipMiddleware(AuthMiddleware)
        static staticHandler() {
          return {};
        }
      }
      new TestController();
    }).toThrow(/cannot be applied to static methods/);
  });
});
