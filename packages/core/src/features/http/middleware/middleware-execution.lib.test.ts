import { describe, expect, it } from 'vitest';
import {
  createContextStorage,
  runInContext,
  ZeltContextNotAvailableError,
  ZeltMiddlewareExecutionError,
} from '../../../kernel';
import { setRequestContext } from '../request';
import type { Next } from './middleware.types';
import type { Handler } from './middleware-execution.lib';
import { composeMiddleware } from './middleware-execution.lib';

const resolver = { get: <T>(cls: new () => T) => new cls() };
const context = () => ({ request: new Request('http://localhost/') });
const execute = (run: Handler) =>
  runInContext(() => {
    const ctx = context();
    setRequestContext(ctx);
    return run(ctx);
  });
describe('middleware execution', () => {
  it('rejects a second call and a call after completion', async () => {
    let late: Next | undefined;
    class Twice {
      async use(next: Next) {
        late = next;
        await next();
        return next();
      }
    }
    const run = composeMiddleware([Twice], resolver, async () => ({
      kind: 'returned',
      response: new Response('ok'),
    }));
    await expect(execute(run)).rejects.toBeInstanceOf(ZeltMiddlewareExecutionError);
    await expect(late?.()).rejects.toBeInstanceOf(ZeltContextNotAvailableError);
  });
  it('identifies middleware without a return value', async () => {
    class Missing {
      use() {}
    }
    // @ts-expect-error JavaScript consumers can omit the response
    const run = composeMiddleware([Missing], resolver, async () => new Response());
    await expect(execute(run)).rejects.toThrow(/Missing/);
  });
  it.each(['success', 'failure'])('restores nested storage after %s', async (outcome) => {
    const storage = createContextStorage<string>('nested');
    const seen: (string | undefined)[] = [];
    const observe = () => seen.push(storage.get());
    class Outer {
      async use(next: Next) {
        try {
          return await storage.run('outer', next);
        } finally {
          observe();
        }
      }
    }
    class Inner {
      async use(next: Next) {
        try {
          return await storage.run('inner', next);
        } finally {
          observe();
        }
      }
    }
    const run = composeMiddleware([Outer, Inner], resolver, async () => {
      observe();
      if (outcome === 'failure') throw new Error('failed');
      return { kind: 'returned', response: new Response('ok') };
    });
    if (outcome === 'failure') await expect(execute(run)).rejects.toThrow('failed');
    else expect(await (await execute(run)).response.text()).toBe('ok');
    expect(seen).toEqual(['inner', 'outer', undefined]);
  });
});
