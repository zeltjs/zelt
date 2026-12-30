/* biome-ignore-all lint/complexity/noStaticOnlyClass: test fixtures */
import { describe, expect, it } from 'vitest';

import { getSourcePosition, resolveDefinitionPosition, resolvePosition } from '../inspect/index';
import type { ClassDecoratorFn, StackTrace } from '../runtime/index';
import {
  aggregateMembers,
  CaptureStackError,
  captureStackTrace,
  composeClassDecorators,
  composeMethodDecorators,
  composePropertyDecorators,
  createClassDecorator,
  createMethodDecorator,
  createPropertyDecorator,
  dispatchClassOrMethodDecorator,
  getClassMetadata,
  recordClass,
  recordMethod,
  recordProperty,
} from '../runtime/index';

describe('captureStackTrace and resolvePosition', () => {
  it('captureStackTrace returns StackTrace with error', () => {
    const trace = captureStackTrace();
    expect(trace).toBeDefined();
    expect(trace?.error).toBeInstanceOf(CaptureStackError);
    expect(trace?.error.name).toBe('CaptureStackError');
  });

  it('resolvePosition extracts position from trace', () => {
    const trace = captureStackTrace();
    const pos = resolvePosition(trace);

    expect(pos).toBeDefined();
    expect(pos?.sourceFile).toContain('runtime.test.ts');
    expect(typeof pos?.line).toBe('number');
    expect(typeof pos?.column).toBe('number');
    expect(pos?.line).toBeGreaterThan(0);
    expect(pos?.column).toBeGreaterThan(0);
  });

  it('resolvePosition accepts custom isFrameworkPath filter', () => {
    const trace = captureStackTrace();

    const allFramework = resolvePosition(trace, { isFrameworkPath: () => true });
    expect(allFramework).toBeUndefined();

    const skipTestAndNodeModules = resolvePosition(trace, {
      isFrameworkPath: (p) => p.includes('runtime.test.ts') || p.includes('/node_modules/'),
    });
    expect(skipTestAndNodeModules).toBeUndefined();
  });

  it.each([
    {
      name: 'SWC class decorator getter',
      defineFrame: '    at /tmp/app/controller.ts:12:3',
      definitionLine: 140,
      callFrames: [
        '    at applyClassDecs (/tmp/app/controller.ts:100:1)',
        '    at get c (/tmp/app/controller.ts:120:1)',
        '    at /tmp/app/controller.ts:140:1',
      ],
    },
    {
      name: 'genuine user getter',
      defineFrame: '    at get c (/tmp/app/controller.ts:12:3)',
      definitionLine: 14,
      callFrames: ['    at get c (/tmp/app/controller.ts:14:1)'],
    },
    {
      name: 'user getter calling a legacy decorator helper',
      defineFrame: '    at get c (/tmp/app/controller.ts:12:3)',
      definitionLine: 14,
      callFrames: [
        '    at __decorate (/tmp/app/controller.ts:100:1)',
        '    at get c (/tmp/app/controller.ts:14:1)',
      ],
    },
    {
      name: 'user getter calling a class decorator helper',
      defineFrame: '    at get c (/tmp/app/controller.ts:12:3)',
      definitionLine: 14,
      callFrames: [
        '    at applyClassDecs (/tmp/app/controller.ts:100:1)',
        '    at get c (/tmp/app/controller.ts:14:1)',
      ],
    },
    {
      name: 'user getter following a synthetic class decorator getter',
      defineFrame: '    at get c (/tmp/app/controller.ts:12:3)',
      definitionLine: 14,
      callFrames: [
        '    at applyClassDecs (/tmp/app/controller.ts:100:1)',
        '    at get c (/tmp/app/controller.ts:120:1)',
        '    at get c (/tmp/app/controller.ts:14:1)',
      ],
    },
  ])(
    'resolvePosition handles $name without guessing coordinates',
    ({ defineFrame, callFrames, definitionLine }) => {
      const callError = new CaptureStackError();
      const trace: StackTrace = {
        _brand: 'StackTrace',
        error: new CaptureStackError(),
        callError,
      };
      const internal = '    at capture (/some/framework/internal.ts:10:1)';
      const outer = '    at run (/tmp/test-runner.ts:1:1)';
      trace.error.stack = ['Error: define stack', internal, defineFrame, outer].join('\n');
      callError.stack = ['Error: call stack', internal, ...callFrames, outer].join('\n');

      expect(resolvePosition(trace)).toEqual({
        sourceFile: '/tmp/app/controller.ts',
        line: 12,
        column: 3,
      });
      expect(resolveDefinitionPosition(trace)).toEqual({
        sourceFile: '/tmp/app/controller.ts',
        line: definitionLine,
        column: 1,
      });
    },
  );

  it('resolvePosition skips wrapper frames identified by define/call diff', () => {
    // Simulate what createClassDecorator does internally: a wrapper (e.g.
    // @zeltjs/core's Controller) calls into the decorator factory, so its file
    // appears in the define-time stack but not in the call-time stack. The
    // inspect compares the stored define-time stack with the call-time stack
    // and skips wrapper files that only exist at define time.
    const wrapperFile = '/tmp/app/wrappers/controller.ts';
    const userFile = '/tmp/app/user.controller.ts';
    const callError = new CaptureStackError();
    const trace: StackTrace = {
      _brand: 'StackTrace',
      error: new CaptureStackError(),
      callError,
    };
    trace.error.stack = [
      'Error: mock stack',
      `    at someInternal (/some/framework/internal.ts:10:1)`,
      `    at Controller (${wrapperFile}:5:3)`,
      `    at ${userFile}:6:1`,
    ].join('\n');
    callError.stack = [
      'Error: mock call stack',
      `    at someInternal (/some/framework/internal.ts:10:1)`,
      `    at ${userFile}:6:1`,
    ].join('\n');

    const pos = resolvePosition(trace);

    expect(pos?.sourceFile).toBe(userFile);
    expect(pos?.line).toBe(6);
    expect(pos?.column).toBe(1);
  });
});

describe('metadata store', () => {
  it('reads inherited members without a base class decorator and isolates siblings', () => {
    abstract class Base {
      @createMethodDecorator({ method: 'base' })
      inherited() {}
      @createMethodDecorator({ method: 'old' })
      replaced() {}
      @createMethodDecorator({ method: 'hidden' })
      hidden() {}
      @createPropertyDecorator({ column: true })
      value = '';
    }
    @createClassDecorator({ name: 'first' })
    class First extends Base {
      @createMethodDecorator({ method: 'new' })
      override replaced() {}
      override hidden() {}
    }
    @createClassDecorator({ name: 'second' })
    class Second extends Base {}
    expect(getClassMetadata(First)).toEqual({
      props: [{ name: 'first' }],
      methods: [
        { name: 'replaced', props: [{ method: 'new' }] },
        { name: 'inherited', props: [{ method: 'base' }] },
      ],
      properties: [{ name: 'value', props: [{ column: true }] }],
    });
    expect(getClassMetadata(Second)?.methods.map(({ name }) => name)).toEqual([
      'inherited',
      'replaced',
      'hidden',
    ]);
    expect(getClassMetadata(Base)?.methods).toHaveLength(3);
    expect(getClassMetadata(First)?.methods).toHaveLength(2);
  });

  it('reads undecorated legacy bases without inheriting class annotations', () => {
    class Base {
      inherited() {}
    }
    createMethodDecorator({ inherited: true })(Base.prototype, 'inherited');
    @createClassDecorator({ own: true })
    class Child extends Base {}
    expect(getClassMetadata(Child)).toEqual({
      props: [{ own: true }],
      methods: [{ name: 'inherited', props: [{ inherited: true }] }],
      properties: [],
    });
  });

  describe.each([
    ['an undecorated base', false],
    ['a decorated base', true],
  ])('static members of %s follow the instance inheritance rule', (_label, decorated) => {
    const base = (): ClassDecoratorFn =>
      decorated ? createClassDecorator({ base: true }) : () => undefined;

    it('inherits static method decorators', () => {
      @base()
      class Base {
        @createMethodDecorator({ side: 'static' })
        static make() {}
      }
      @createClassDecorator({ own: true })
      class Child extends Base {}
      expect(getClassMetadata(Child)?.methods).toEqual([
        { name: 'make', props: [{ side: 'static' }] },
      ]);
    });

    it('drops a static decorator when the static method is overridden', () => {
      @base()
      class Base {
        @createMethodDecorator({ side: 'static' })
        static make() {}
      }
      @createClassDecorator({ own: true })
      class Child extends Base {
        static override make() {}
      }
      expect(getClassMetadata(Child)?.methods).toEqual([]);
    });

    it('keeps decorators of the other side when only a same-named member is redeclared', () => {
      @base()
      class Base {
        @createMethodDecorator({ side: 'static' })
        static run() {}
        @createMethodDecorator({ side: 'instance' })
        go() {}
      }
      @createClassDecorator({ own: true })
      class Child extends Base {
        run() {}
        static go() {}
      }
      expect(getClassMetadata(Child)?.methods).toEqual([
        { name: 'run', props: [{ side: 'static' }] },
        { name: 'go', props: [{ side: 'instance' }] },
      ]);
    });

    it('keeps property decorators when a field is redeclared on either side', () => {
      @base()
      class Base {
        @createPropertyDecorator({ side: 'instance' })
        value = '';
        @createPropertyDecorator({ side: 'static' })
        static label = '';
      }
      @createClassDecorator({ own: true })
      class DecoratedChild extends Base {
        override value = 'child';
        static override label = 'child';
      }
      class PlainChild extends Base {
        override value = 'child';
        static override label = 'child';
      }
      for (const child of [DecoratedChild, PlainChild]) {
        const properties = getClassMetadata(child)?.properties;
        expect(properties).toEqual(
          expect.arrayContaining([
            { name: 'value', props: [{ side: 'instance' }] },
            { name: 'label', props: [{ side: 'static' }] },
          ]),
        );
        expect(properties).toHaveLength(2);
      }
    });

    it('keeps a static and an instance member of the same name apart', () => {
      @base()
      class Base {
        @createMethodDecorator({ side: 'static' })
        static run() {}
        @createMethodDecorator({ side: 'instance' })
        run() {}
      }
      @createClassDecorator({ own: true })
      class Child extends Base {}
      expect(getClassMetadata(Child)?.methods).toEqual(
        expect.arrayContaining([
          { name: 'run', props: [{ side: 'static' }] },
          { name: 'run', props: [{ side: 'instance' }] },
        ]),
      );
      expect(getClassMetadata(Child)?.methods).toHaveLength(2);
    });
  });

  it('applies the same static rule to legacy decorators', () => {
    class Base {
      static make() {}
      static keep() {}
    }
    for (const name of ['make', 'keep'] as const)
      createMethodDecorator({ legacy: name })(
        Base,
        name,
        Object.getOwnPropertyDescriptor(Base, name),
      );
    class Child extends Base {
      static override make() {}
    }
    createClassDecorator({ own: true })(Child);
    expect(getClassMetadata(Child)?.methods).toEqual([
      { name: 'keep', props: [{ legacy: 'keep' }] },
    ]);
  });

  const mockTrace: StackTrace = { _brand: 'StackTrace', error: new CaptureStackError() };

  it('recordClass stores class metadata', () => {
    class TestClass {}
    const classKey = {};

    recordClass(TestClass, mockTrace, { basePath: '/api' });
    aggregateMembers(TestClass, classKey);
    const meta = getClassMetadata(TestClass);

    expect(meta?.props).toEqual([{ basePath: '/api' }]);
    expect(meta?.methods).toEqual([]);
    expect(meta?.properties).toEqual([]);
  });

  it('recordMethod + aggregateMembers stores method metadata', () => {
    class TestClass {}
    const classKey = {};

    recordMethod(classKey, 'getUser', false, mockTrace, { method: 'GET' });
    recordClass(TestClass, mockTrace, {});
    aggregateMembers(TestClass, classKey);

    const meta = getClassMetadata(TestClass);
    expect(meta?.methods).toHaveLength(1);
    expect(meta?.methods[0]?.name).toBe('getUser');
    expect(meta?.methods[0]?.props).toEqual([{ method: 'GET' }]);
  });

  it('recordMethod supports symbol-named methods', () => {
    class TestClass {}
    const classKey = {};
    const sym = Symbol('handler');

    recordMethod(classKey, sym, false, mockTrace, { method: 'POST' });
    recordClass(TestClass, mockTrace, {});
    aggregateMembers(TestClass, classKey);

    const meta = getClassMetadata(TestClass);
    expect(meta?.methods).toHaveLength(1);
    expect(meta?.methods[0]?.name).toBe(sym);
    expect(meta?.methods[0]?.props).toEqual([{ method: 'POST' }]);
  });

  it('recordProperty + aggregateMembers stores property metadata', () => {
    class TestClass {}
    const classKey = {};

    recordProperty(classKey, 'name', false, mockTrace, { nullable: false });
    recordClass(TestClass, mockTrace, {});
    aggregateMembers(TestClass, classKey);

    const meta = getClassMetadata(TestClass);
    expect(meta?.properties).toHaveLength(1);
    expect(meta?.properties[0]?.name).toBe('name');
    expect(meta?.properties[0]?.props).toEqual([{ nullable: false }]);
  });

  it('recordProperty supports symbol-named properties', () => {
    class TestClass {}
    const classKey = {};
    const sym = Symbol('secret');

    recordProperty(classKey, sym, false, mockTrace, { encrypted: true });
    recordClass(TestClass, mockTrace, {});
    aggregateMembers(TestClass, classKey);

    const meta = getClassMetadata(TestClass);
    expect(meta?.properties).toHaveLength(1);
    expect(meta?.properties[0]?.name).toBe(sym);
    expect(meta?.properties[0]?.props).toEqual([{ encrypted: true }]);
  });

  it('returns undefined for class without metadata', () => {
    class NoMetaClass {}
    expect(getClassMetadata(NoMetaClass)).toBeUndefined();
  });

  it('accepts undefined trace and still stores metadata', () => {
    class TestClass {}
    const classKey = {};
    recordClass(TestClass, undefined, { kind: 'X' });
    aggregateMembers(TestClass, classKey);
    const meta = getClassMetadata(TestClass);
    expect(meta?.props).toEqual([{ kind: 'X' }]);
  });

  it('appends props when the same class is decorated multiple times', () => {
    class TestClass {}
    const classKey = {};
    recordClass(TestClass, mockTrace, { decorator: 'Controller', basePath: '/api' });
    recordClass(TestClass, mockTrace, { decorator: 'UseMiddleware', middlewares: ['auth'] });
    aggregateMembers(TestClass, classKey);
    const meta = getClassMetadata(TestClass);
    expect(meta?.props).toEqual([
      { decorator: 'Controller', basePath: '/api' },
      { decorator: 'UseMiddleware', middlewares: ['auth'] },
    ]);
  });

  it('appends props when the same method receives multiple decorators', () => {
    class TestClass {}
    const classKey = {};
    recordMethod(classKey, 'handler', false, mockTrace, { decorator: 'Route', method: 'GET' });
    recordMethod(classKey, 'handler', false, mockTrace, {
      decorator: 'Authorized',
      roles: ['admin'],
    });
    recordClass(TestClass, mockTrace, {});
    aggregateMembers(TestClass, classKey);
    const meta = getClassMetadata(TestClass);
    expect(meta?.methods).toHaveLength(1);
    expect(meta?.methods[0]?.props).toEqual([
      { decorator: 'Route', method: 'GET' },
      { decorator: 'Authorized', roles: ['admin'] },
    ]);
  });
});

describe('trace capture timing', () => {
  it('createClassDecorator captures trace at decoration time, not factory time', () => {
    const Controller = (basePath: string) => createClassDecorator({ basePath });

    @Controller('/api')
    class TestClass {}

    const pos = getSourcePosition(TestClass);

    expect(pos?.sourceFile).toContain('runtime.test.ts');
    expect(pos?.line).toBeGreaterThan(0);
  });

  it('composeClassDecorators captures trace at decoration site, not child factory time', () => {
    const Controller = (path: string) => createClassDecorator({ path });
    const Marker = () => createClassDecorator({ type: 'marker' });

    const composeDefinitionLine = resolvePosition(captureStackTrace())?.line ?? 0;
    const GraphqlController = (path: string) => composeClassDecorators(Controller(path), Marker());

    @GraphqlController('/api')
    class UserResolver {}

    const meta = getClassMetadata(UserResolver);
    const pos = getSourcePosition(UserResolver);

    expect(pos?.sourceFile).toContain('runtime.test.ts');
    expect(pos?.line).toBeGreaterThan(0);
    expect(pos?.line).toBeGreaterThan(composeDefinitionLine);
    expect(meta?.props).toEqual([{ path: '/api' }, { type: 'marker' }]);
  });
});

describe('decorator factories', () => {
  it('createClassDecorator stores metadata on class', () => {
    const Controller = (basePath: string) => createClassDecorator({ basePath });

    @Controller('/users')
    class UserController {}

    const meta = getClassMetadata(UserController);
    expect(meta).toBeDefined();
    expect(meta?.props).toEqual([{ basePath: '/users' }]);
    const pos = getSourcePosition(UserController);
    expect(pos?.sourceFile).toContain('runtime.test.ts');
  });

  it('createClassDecorator works alone without method/property decorators', () => {
    const Service = () => createClassDecorator({ type: 'service' });

    @Service()
    class SimpleService {}

    const meta = getClassMetadata(SimpleService);
    expect(meta).toBeDefined();
    expect(meta?.props).toEqual([{ type: 'service' }]);
    expect(meta?.methods).toHaveLength(0);
    expect(meta?.properties).toHaveLength(0);
  });

  it('createMethodDecorator stores metadata on method', () => {
    const Controller = () => createClassDecorator({});
    const Get = (path: string) => createMethodDecorator({ method: 'GET', path });

    @Controller()
    class TestController {
      @Get('/items')
      getItems() {}
    }

    const meta = getClassMetadata(TestController);
    expect(meta?.methods).toHaveLength(1);
    expect(meta?.methods[0]?.props).toEqual([{ method: 'GET', path: '/items' }]);
  });

  it('createPropertyDecorator stores metadata on property', () => {
    const Entity = () => createClassDecorator({});
    const Column = (opts?: { nullable?: boolean }) =>
      createPropertyDecorator({ nullable: opts?.nullable ?? false });

    @Entity()
    class User {
      @Column()
      name!: string;

      @Column({ nullable: true })
      email?: string;
    }

    const meta = getClassMetadata(User);
    expect(meta?.properties).toHaveLength(2);
    expect(meta?.properties[0]?.props).toEqual([{ nullable: false }]);
    expect(meta?.properties[1]?.props).toEqual([{ nullable: true }]);
  });
});

describe('create* options', () => {
  it('createClassDecorator captures trace at factory call time', () => {
    const Controller = () => createClassDecorator({ decorator: 'Controller' });

    @Controller()
    class Foo {}

    const meta = getClassMetadata(Foo);
    const pos = getSourcePosition(Foo);
    expect(pos).toBeDefined();
    expect(pos?.sourceFile).toBeTruthy();
    expect(pos?.line).toBeGreaterThan(0);
    expect(pos?.column).toBeGreaterThan(0);
    expect(meta?.props).toEqual([{ decorator: 'Controller' }]);
  });

  it('createMethodDecorator rejectStatic throws on static methods', () => {
    const Get = () =>
      createMethodDecorator(
        { decorator: 'Route', method: 'GET' },
        { rejectStatic: () => new Error('static not allowed for GET') },
      );

    const apply = () => {
      class Foo {
        @Get()
        static handler() {}
      }
      void Foo;
    };

    expect(apply).toThrow(/static not allowed for GET/);
  });

  it('createMethodDecorator without rejectStatic accepts static methods', () => {
    const Tag = () => createMethodDecorator({ decorator: 'Tag' });

    class Foo {
      @Tag()
      static handler() {}
    }

    const meta = getClassMetadata(Foo);
    expect(meta?.methods).toEqual([{ name: 'handler', props: [{ decorator: 'Tag' }] }]);
  });

  it('createClassDecorator rejectIfApplied callback can veto a second application', () => {
    const Once = () =>
      createClassDecorator(
        { decorator: 'Once' },
        {
          rejectIfApplied: (existing: readonly object[]) =>
            existing.some((p) => (p as { decorator?: string }).decorator === 'Once')
              ? new Error('Once already applied')
              : undefined,
        },
      );

    const apply = () => {
      @Once()
      @Once()
      class Foo {}
      void Foo;
    };

    expect(apply).toThrow(/Once already applied/);
  });

  it('createClassDecorator rejectIfApplied returns undefined when no conflict', () => {
    const Marker = () =>
      createClassDecorator({ decorator: 'Marker' }, { rejectIfApplied: () => undefined });

    @Marker()
    class Foo {}

    expect(getClassMetadata(Foo)?.props).toEqual([{ decorator: 'Marker' }]);
  });

  it('createClassDecorator stacks multiple decorators by appending props', () => {
    const Controller = (basePath: string) =>
      createClassDecorator({ decorator: 'Controller', basePath });
    const UseAuth = () => createClassDecorator({ decorator: 'UseAuth' });

    @UseAuth()
    @Controller('/users')
    class Foo {}

    const meta = getClassMetadata(Foo);
    expect(meta?.props).toEqual([
      { decorator: 'Controller', basePath: '/users' },
      { decorator: 'UseAuth' },
    ]);
  });

  it('dispatchClassOrMethodDecorator treats TC39 class contexts without metadata as class decorators', () => {
    const apply = dispatchClassOrMethodDecorator(
      createClassDecorator({ decorator: 'Class' }),
      createMethodDecorator({ decorator: 'Method' }),
    );
    class Foo {}
    const ctx = {
      kind: 'class',
      name: 'Foo',
      addInitializer: () => {},
    } as unknown as ClassDecoratorContext;

    const result = (apply as unknown as (value: unknown, ctx: ClassDecoratorContext) => unknown)(
      Foo,
      ctx,
    );

    expect(result).toBeUndefined();
    expect(getClassMetadata(Foo)?.props).toEqual([{ decorator: 'Class' }]);
  });

  describe('legacy decorator support', () => {
    it('legacy class decorator stores metadata and returns the target', () => {
      class Foo {}
      const apply = createClassDecorator({ decorator: 'Controller', basePath: '/x' });
      const result = (apply as unknown as (target: unknown) => unknown)(Foo);
      expect(result).toBe(Foo);
      const meta = getClassMetadata(Foo);
      expect(meta?.props).toEqual([{ decorator: 'Controller', basePath: '/x' }]);
    });

    it('legacy instance method flushes via legacy class decorator', () => {
      class Foo {}
      const method = createMethodDecorator({ decorator: 'Route', method: 'GET' });
      (method as unknown as (target: unknown, name: string, desc: object) => void)(
        Foo.prototype,
        'handler',
        { value: () => {} },
      );
      const cls = createClassDecorator({ decorator: 'Controller' });
      (cls as unknown as (target: unknown) => void)(Foo);
      const meta = getClassMetadata(Foo);
      expect(meta?.methods).toHaveLength(1);
      expect(meta?.methods[0]?.name).toBe('handler');
      expect(meta?.methods[0]?.props).toEqual([{ decorator: 'Route', method: 'GET' }]);
    });

    it('legacy static method invokes rejectStatic factory', () => {
      class Foo {}
      const method = createMethodDecorator(
        { decorator: 'Route' },
        { rejectStatic: () => new Error('static not allowed (legacy)') },
      );
      expect(() =>
        (method as unknown as (target: unknown, name: string, desc: object) => void)(
          Foo,
          'staticHandler',
          { value: () => {} },
        ),
      ).toThrow(/static not allowed \(legacy\)/);
    });

    it('legacy property decorator flushes via legacy class decorator', () => {
      class Foo {}
      const field = createPropertyDecorator({ decorator: 'Column', nullable: false });
      (field as unknown as (target: unknown, name: string) => void)(Foo.prototype, 'name');
      const cls = createClassDecorator({ decorator: 'Container' });
      (cls as unknown as (target: unknown) => void)(Foo);
      const meta = getClassMetadata(Foo);
      expect(meta?.properties).toHaveLength(1);
      expect(meta?.properties[0]?.name).toBe('name');
      expect(meta?.properties[0]?.props).toEqual([{ decorator: 'Column', nullable: false }]);
    });

    it('TC39 class decorator returns undefined to avoid replacement', () => {
      const apply = createClassDecorator({ decorator: 'Controller' });
      class Foo {}
      const ctx: ClassDecoratorContext = {
        kind: 'class',
        name: 'Foo',
        addInitializer: () => {},
        metadata: {} as DecoratorMetadata,
      };
      const result = (apply as unknown as (value: unknown, ctx: ClassDecoratorContext) => unknown)(
        Foo,
        ctx,
      );
      expect(result).toBeUndefined();
    });

    it('TC39 class decorator without metadata still records class metadata and invokes afterApply', () => {
      const applied: unknown[] = [];
      const apply = createClassDecorator(
        { decorator: 'Controller' },
        { afterApply: (cls) => applied.push(cls) },
      );
      class Foo {}
      const ctx = {
        kind: 'class',
        name: 'Foo',
        addInitializer: () => {},
      } as unknown as ClassDecoratorContext;
      const result = (apply as unknown as (value: unknown, ctx: ClassDecoratorContext) => unknown)(
        Foo,
        ctx,
      );

      expect(result).toBeUndefined();
      expect(applied).toEqual([Foo]);
      expect(getClassMetadata(Foo)?.props).toEqual([{ decorator: 'Controller' }]);
    });
  });

  it('rejects a TC39 method at decoration time when metadata is unavailable', () => {
    const apply = createMethodDecorator({ decorator: 'Get' });
    const context = { kind: 'method', name: 'greet', metadata: undefined };
    expect(() => Reflect.apply(apply, undefined, [() => {}, context])).toThrow(
      /method.*greet.*Symbol\.metadata/,
    );
  });

  it('rejects a TC39 field without metadata and identifies symbol keys', () => {
    const apply = createPropertyDecorator({ decorator: 'Column' });
    const context = { kind: 'field', name: Symbol('id') };
    expect(() => Reflect.apply(apply, undefined, [undefined, context])).toThrow(
      /field.*Symbol\(id\).*Symbol\.metadata/,
    );
  });

  it('createPropertyDecorator saves metadata', () => {
    const Container = () => createClassDecorator({ decorator: 'Container' });
    const Column = (opts?: { nullable?: boolean }) =>
      createPropertyDecorator({
        decorator: 'Column',
        nullable: opts?.nullable ?? false,
      });

    @Container()
    class Foo {
      @Column()
      name!: string;
    }

    const meta = getClassMetadata(Foo);
    expect(meta?.properties).toHaveLength(1);
    expect(meta?.properties[0]?.props).toEqual([{ decorator: 'Column', nullable: false }]);
  });
});
describe('compose* functions', () => {
  it('composeMethodDecorators combines multiple method decorators', () => {
    const Controller = () => createClassDecorator({});
    const Route = (method: string, path: string) =>
      createMethodDecorator({ decorator: 'Route', method, path });
    const Query = (path: string) =>
      composeMethodDecorators(Route('GET', path), createMethodDecorator({ decorator: 'Query' }));

    @Controller()
    class TestController {
      @Query('/users')
      getUsers() {}
    }

    const meta = getClassMetadata(TestController);
    expect(meta?.methods).toHaveLength(1);
    expect(meta?.methods[0]?.props).toEqual([
      { decorator: 'Route', method: 'GET', path: '/users' },
      { decorator: 'Query' },
    ]);
  });

  it('composePropertyDecorators combines multiple property decorators', () => {
    const Entity = () => createClassDecorator({});
    const Column = (opts?: { nullable?: boolean }) =>
      createPropertyDecorator({ decorator: 'Column', nullable: opts?.nullable ?? false });
    const Searchable = () => createPropertyDecorator({ decorator: 'Searchable' });
    const SearchableColumn = (opts?: { nullable?: boolean }) =>
      composePropertyDecorators(Column(opts), Searchable());

    @Entity()
    class User {
      @SearchableColumn()
      name!: string;
    }

    const meta = getClassMetadata(User);
    expect(meta?.properties).toHaveLength(1);
    expect(meta?.properties[0]?.props).toEqual([
      { decorator: 'Column', nullable: false },
      { decorator: 'Searchable' },
    ]);
  });
});
