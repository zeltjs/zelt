import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const blocker = 'data:text/javascript,' + encodeURIComponent(`
  import { registerHooks } from 'node:module';
  registerHooks({ resolve(specifier, context, next) {
    if (specifier === 'node:async_hooks' || specifier === 'async_hooks') {
      throw new Error('ALS is unavailable in this runtime');
    }
    return next(specifier, context);
  }});
`);

describe('portable context distribution', () => {
  for (const format of ['esm', 'cjs']) {
    it(`shares GraphQL with the bundled HTTP handler in ${format}`, () => {
      const source = `
        import assert from 'node:assert/strict';
        import { createRequire, registerHooks } from 'node:module';
        // A nested handler installation may resolve another GraphQL peer. It must
        // not be consulted by the bundled handler in either distribution format.
        registerHooks({ resolve(specifier, context, next) {
          if (specifier === 'graphql' && context.parentURL?.includes('/graphql-http/')) {
            throw new Error('The external handler resolved a separate GraphQL peer');
          }
          return next(specifier, context);
        }});
        const core = ${format === 'esm'
          ? "await import('./packages/core/dist/index.js')"
          : "createRequire(import.meta.url)('./packages/core/dist/index.cjs')"};
        const gql = ${format === 'esm'
          ? "await import('./packages/graphql/dist/index.js')"
          : "createRequire(import.meta.url)('./packages/graphql/dist/index.cjs')"};
        class HelloResolver { hello() { return 'world'; } }
        gql.Query()(HelloResolver.prototype, 'hello', Object.getOwnPropertyDescriptor(HelloResolver.prototype, 'hello'));
        gql.Resolver()(HelloResolver);
        const resolvers = [HelloResolver];
        const resolversHash = await gql.computeGraphqlPrebuiltHash('/graphql', resolvers);
        const prebuilt = { version: 1, features: { graphql: { graphql: {
          resolversHash,
          runtime: { schemaSdl: 'type Query { hello: String! }',
            bindings: { Query: { hello: { resolver: 'HelloResolver', method: 'hello' } } } }
        } } } };
        const runtime = await core.createApp([
          core.http({ children: [gql.graphql({ path: '/graphql', resolvers })] })
        ], { contextMode: 'sync' }).createRuntime({ prebuilt });
        try {
          const response = await runtime.http.request('/graphql', {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ query: '{ hello }' })
          });
          assert.equal(response.status, 200);
          assert.deepEqual(await response.json(), { data: { hello: 'world' } });
        } finally { await runtime.shutdown(); }
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: rootDir, encoding: 'utf8', timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });

    it(`calls injected HTTP during ${format} startup without async_hooks`, () => {
      const source = `
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        const core = ${format === 'esm'
          ? "await import('./packages/core/dist/index.js')"
          : "createRequire(import.meta.url)('./packages/core/dist/index.cjs')"};
        class Endpoint { handle() { return { ok: true }; } }
        core.Get('/')(Endpoint.prototype, 'handle', Object.getOwnPropertyDescriptor(Endpoint.prototype, 'handle'));
        core.Controller('/')(Endpoint);
        const web = core.http({ controllers: [Endpoint] });
        let starts = 0;
        class Consumer {
          constructor() {
            const api = core.injectFeature(web);
            core.inject(core.LifecycleManager).register({
              startup: async () => {
                assert.equal(++starts, 1);
                const scope = core.captureContext();
                assert.equal((await api.request('/')).status, 200);
                const response = await scope.run(() => api.request('/'));
                assert.deepEqual(await response.json(), { ok: true });
              },
              shutdown() {},
            });
          }
        }
        core.Injectable()(Consumer);
        const hooks = { key: 'hooks', blueprint: () => ({}), featureClasses: () => [],
          realize: async resolver => ({ consumer: await resolver.get(Consumer) }) };
        const runtime = await core.createApp([web, hooks], { contextMode: 'sync' }).createRuntime();
        assert.equal(starts, 1);
        await runtime.shutdown();
      `;
      const result = spawnSync(process.execPath, ['--import', blocker, '--input-type=module', '--eval', source], {
        cwd: rootDir, encoding: 'utf8', timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });

    it(`runs the ${format} core without importing async_hooks`, () => {
      const source = `
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        const core = ${format === 'esm'
          ? "await import('./packages/core/dist/index.js')"
          : "createRequire(import.meta.url)('./packages/core/dist/index.cjs')"};
        class Value {
          async use(next, req = core.request()) {
            await Promise.resolve();
            return next(req.queryParam('id'));
          }
        }
        core.Middleware(Value);
        class Endpoint {
          async handle(req = core.request(), value = core.middlewareValue(Value)) {
            await Promise.resolve();
            assert.throws(() => core.middlewareValue(Value), /outside entry execution/);
            return { value, body: await req.body() };
          }
        }
        core.Post('/')(Endpoint.prototype, 'handle', Object.getOwnPropertyDescriptor(Endpoint.prototype, 'handle'));
        core.UseMiddleware(Value)(Endpoint);
        core.Controller('/')(Endpoint);
        class Diagnostics { onError(error) { return Response.json({ message: error.message, stack: error.stack }, { status: 500 }); } }
        core.ErrorHandler(Diagnostics);
        const runtime = await core.createApp([core.http({ controllers: [Endpoint], errorHandlers: [Diagnostics] })], { contextMode: 'sync' }).createRuntime();
        const responses = await Promise.all(Array.from({ length: 20 }, (_, id) =>
          runtime.http.request('/?id=' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
        ));
        for (const [id, response] of responses.entries()) {
          const payload = await response.json();
          assert.equal(response.status, 200, JSON.stringify(payload));
          assert.deepEqual(payload, { value: String(id), body: { id } });
        }
        await runtime.shutdown();
        await assert.rejects(core.createApp([]).createRuntime(), /enableAsyncContext/);
        await assert.rejects(core.createApp([], { contextMode: 'invalid' }).createRuntime(), /Context mode must be/);
      `;
      const result = spawnSync(process.execPath, ['--import', blocker, '--input-type=module', '--eval', source], {
        cwd: rootDir, encoding: 'utf8', timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });

    it(`runs each ${format} app in its declared mode once ALS is provided`, () => {
      const coreLoad = format === 'esm'
        ? "await import('./packages/core/dist/index.js')"
        : "createRequire(import.meta.url)('./packages/core/dist/index.cjs')";
      const asyncLoad = format === 'esm'
        ? "await import('./packages/core/dist/async-context/index.js')"
        : "createRequire(import.meta.url)('./packages/core/dist/async-context/index.cjs')";
      const source = `
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        const core = ${coreLoad};
        class Endpoint {
          async handle(req = core.request()) {
            const captured = core.captureContext();
            await Promise.resolve();
            if (captured.mode === 'sync') assert.throws(() => core.request(), /outside entry execution/);
            else assert.equal(core.request().path(), req.path());
            return { mode: captured.mode, path: req.path() };
          }
        }
        core.Get('/')(Endpoint.prototype, 'handle', Object.getOwnPropertyDescriptor(Endpoint.prototype, 'handle'));
        core.Controller('/')(Endpoint);
        const syncApp = core.createApp([core.http({ controllers: [Endpoint] })], { contextMode: 'sync' });
        const asyncApp = core.createApp([core.http({ controllers: [Endpoint] })]);
        await assert.rejects(asyncApp.createRuntime(), /enableAsyncContext/);
        const asyncContext = ${asyncLoad};
        asyncContext.enableAsyncContext();
        asyncContext.enableAsyncContext();
        const portable = await syncApp.createRuntime();
        const asynchronous = await asyncApp.createRuntime();
        const [syncResult, asyncResult] = await Promise.all([portable.http.request('/'), asynchronous.http.request('/')]);
        assert.equal(syncResult.status, 200);
        assert.equal(asyncResult.status, 200);
        assert.deepEqual(await syncResult.json(), { mode: 'sync', path: '/' });
        assert.deepEqual(await asyncResult.json(), { mode: 'async', path: '/' });
        await portable.shutdown();
        await asynchronous.shutdown();
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', source], {
        cwd: rootDir, encoding: 'utf8', timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
    });
  }
});
