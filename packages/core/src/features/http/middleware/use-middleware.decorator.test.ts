import { describe, expect, it } from 'vitest';
import { Injectable } from '../../../kernel';
import { controllerPolicies } from '../routing';
import { Controller } from '../routing/controller.decorator';
import { Get } from '../routing/http-method.decorator';
import type { MiddlewareInstance } from './middleware.types';
import { MiddlewareWithOptions } from './middleware-with-options.lib';
import { UseMiddleware } from './use-middleware.decorator';

class TestMiddleware implements MiddlewareInstance {
  async use(next: () => Promise<void>) {
    await next();
    return undefined;
  }
}

class AnotherMiddleware implements MiddlewareInstance {
  async use(next: () => Promise<void>) {
    await next();
    return undefined;
  }
}

describe('@UseMiddleware', () => {
  it('registers middlewares on controller metadata', () => {
    @UseMiddleware(TestMiddleware)
    @Controller('/test')
    class TestController {
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').controllerInputs;
    expect(inputs).toEqual([TestMiddleware]);
  });

  it('preserves the application order of stacked controller middleware', () => {
    @UseMiddleware(TestMiddleware)
    @UseMiddleware(AnotherMiddleware)
    @Controller('/test')
    class TestController {
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').controllerInputs;
    expect(inputs).toEqual([AnotherMiddleware, TestMiddleware]);
  });

  it('appends middlewares on method metadata', () => {
    @Controller('/test')
    class TestController {
      @UseMiddleware(TestMiddleware)
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').methodInputs;
    expect(inputs).toEqual([TestMiddleware]);
  });

  it('appends multiple method-level middlewares', () => {
    @Controller('/test')
    class TestController {
      @UseMiddleware(TestMiddleware)
      @UseMiddleware(AnotherMiddleware)
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').methodInputs;
    expect(inputs).toEqual([AnotherMiddleware, TestMiddleware]);
  });

  it('throws when applied to static method', () => {
    expect(() => {
      @Controller('/test')
      class TestController {
        @UseMiddleware(TestMiddleware)
        static staticHandler() {
          return {};
        }
      }
      new TestController();
    }).toThrow(/cannot be applied to static methods/);
  });

  it('registers a binding (from .with()) on method metadata, keeping the exact bound object as identity', () => {
    @Injectable()
    class OptionsMiddleware extends MiddlewareWithOptions<{ limit: number }> {
      async use(next: () => Promise<void>) {
        await next();
        return undefined;
      }
    }
    const bound = OptionsMiddleware.with({ limit: 100 });

    @Controller('/test')
    class TestController {
      @UseMiddleware(bound)
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').methodInputs;
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toBe(bound);
  });

  it('registers a binding (from .with()) on controller metadata, keeping the exact bound object as identity', () => {
    @Injectable()
    class OptionsMiddleware extends MiddlewareWithOptions<{ limit: number }> {
      async use(next: () => Promise<void>) {
        await next();
        return undefined;
      }
    }
    const bound = OptionsMiddleware.with({ limit: 50 });

    @UseMiddleware(bound)
    @Controller('/test')
    class TestController {
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').controllerInputs;
    expect(inputs[0]).toBe(bound);
  });

  it('accepts a MiddlewareWithOptions<undefined> subclass bare, without .with()', () => {
    @Injectable()
    class OptionalConfigMiddleware extends MiddlewareWithOptions {
      async use(next: () => Promise<void>) {
        await next();
        return undefined;
      }
    }

    @UseMiddleware(OptionalConfigMiddleware)
    @Controller('/test')
    class TestController {
      @Get('/')
      handler() {
        return {};
      }
    }

    const inputs = controllerPolicies(TestController)('handler').controllerInputs;
    expect(inputs).toEqual([OptionalConfigMiddleware]);
  });

  it('rejects registering an options-required middleware without .with() at the type level', () => {
    @Injectable()
    class OptionsMiddleware extends MiddlewareWithOptions<{ limit: number }> {
      async use(next: () => Promise<void>) {
        await next();
        return undefined;
      }
    }

    const registerBare = () => {
      // @ts-expect-error registering the bare class is a type error — there's
      // no options for OptionsMiddleware to run with without .with()
      @UseMiddleware(OptionsMiddleware)
      @Controller('/test')
      class TestController {}
      return TestController;
    };
    void registerBare;
  });

  it('rejects a hand-crafted { middleware, options } object at the type level, even with a valid options shape', () => {
    @Injectable()
    class OptionsMiddleware extends MiddlewareWithOptions<{ limit: number }> {
      async use(next: () => Promise<void>) {
        await next();
        return undefined;
      }
    }

    // Control: the real .with() binding is accepted (proves the rejection
    // below is about the hand-crafted shape, not about OptionsMiddleware).
    const registerBound = () => {
      @UseMiddleware(OptionsMiddleware.with({ limit: 100 }))
      @Controller('/test')
      class TestController {}
      return TestController;
    };
    void registerBound;

    const registerForged = () => {
      // @ts-expect-error a hand-crafted { middleware, options } object is not
      // a valid BoundMiddleware — only MiddlewareWithOptions.with() can
      // produce one (it carries a brand no other code can construct), so this
      // must be rejected even though `options` has the right shape.
      @UseMiddleware({ middleware: OptionsMiddleware, options: { limit: 100 } })
      @Controller('/test')
      class TestController {}
      return TestController;
    };
    void registerForged;
  });
});
