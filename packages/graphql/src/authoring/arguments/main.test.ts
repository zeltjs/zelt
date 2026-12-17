import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { args, readGraphqlArgs, runWithGraphqlArgs, validateGraphqlArgs } from './main';

const GetUserInput = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
});

describe('args', () => {
  it('returns validated args inside a GraphQL args context', () => {
    const output = runWithGraphqlArgs({ id: 'user-1' }, () => args(GetUserInput));

    expect(output).toEqual({ id: 'user-1' });
  });

  it('throws a validation error when args do not match the schema', () => {
    expect(() => runWithGraphqlArgs({ id: '' }, () => args(GetUserInput))).toThrow(
      /validation failed/i,
    );
  });

  it('throws when called outside a GraphQL args context', () => {
    expect(() => args(GetUserInput)).toThrow(
      'args() requires a GraphQL args context; call it only as a resolver method default parameter.',
    );
  });

  it('throws a clear error for async validation schemas', () => {
    const AsyncInput = {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate: async () => ({ value: { id: 'user-1' } }),
      },
    } as const;

    expect(() => runWithGraphqlArgs({ id: 'user-1' }, () => args(AsyncInput))).toThrow(
      'args() does not support async validation schemas.',
    );
  });

  it('lets generated helpers read raw GraphQL args from the current context', () => {
    const output = runWithGraphqlArgs({ id: 'product-1' }, () =>
      readGraphqlArgs<{ readonly id: string }>(),
    );

    expect(output.id).toBe('product-1');
  });

  it('lets generated helpers validate GraphQL args with Standard Schema', () => {
    const output = runWithGraphqlArgs({ id: 'product-1' }, () => validateGraphqlArgs(GetUserInput));

    expect(output).toEqual({ id: 'product-1' });
  });

  it('isolates concurrent GraphQL args across asynchronous boundaries', async () => {
    const [first, second] = await Promise.all([
      runWithGraphqlArgs({ id: 'first' }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return readGraphqlArgs<{ readonly id: string }>().id;
      }),
      runWithGraphqlArgs({ id: 'second' }, async () => {
        await Promise.resolve();
        return readGraphqlArgs<{ readonly id: string }>().id;
      }),
    ]);

    expect([first, second]).toEqual(['first', 'second']);
    expect(() => readGraphqlArgs()).toThrow(/requires a GraphQL args context/);
  });
});
