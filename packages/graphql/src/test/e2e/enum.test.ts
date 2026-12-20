import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import { createGraphqlExecutor, Query, Resolver } from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

type State = '__proto__' | 'ordinary';

@Resolver()
class Entries {
  @Query()
  state(): State {
    return '__proto__';
  }
  @Query()
  states(): readonly (State | null)[] {
    return [null, '__proto__'];
  }
}

const roundTrip = async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Entries], { tsconfig });
  const parsed = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
  );
  if (!parsed) throw new Error('Invalid generated prebuilt');
  return parsed.runtime;
};

it('preserves enum literals for dependencies and serializes them only at GraphQL output', async () => {
  const execute = createGraphqlExecutor({
    runtime: await roundTrip(),
    resolvers: [Entries],
    resolveResolver: () => new Entries(),
  });
  expect(await execute({ query: '{state states}' })).toEqual({
    data: { state: 'PROTO', states: [null, 'PROTO'] },
  });
});

it('rejects undeclared values, including wire names, only at GraphQL output', async () => {
  const runtime = await roundTrip();
  for (const state of ['invalid', 'PROTO']) {
    const execute = createGraphqlExecutor({
      runtime,
      resolvers: [Entries],
      resolveResolver: () => ({
        state: () => state,
        states: () => [null, state],
      }),
    });
    expect((await execute({ query: '{state}' })).errors?.[0]?.message).toContain(
      'Invalid GraphQL enum value',
    );
    const result = await execute({ query: '{states}' });
    expect(result.data).toEqual({ states: [null, null] });
    expect(result.errors?.[0]?.path).toEqual(['states', 1]);
  }
});

it('rejects missing or inconsistent enum declarations before execution', async () => {
  const runtime = await roundTrip();
  for (const enums of [{}, { State: ['ordinary', 'unknown'] }]) {
    expect(() =>
      createGraphqlExecutor({
        runtime: { ...runtime, enums },
        resolvers: [Entries],
        resolveResolver: () => new Entries(),
      }),
    ).toThrow(/enum definition/);
  }
});

type SortedStatus = 'zulu' | 'alpha';
@Resolver()
class SortedEntries {
  @Query() status(): SortedStatus {
    return 'zulu';
  }
}
it('orders generated enum values independently of TypeScript literal order', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([SortedEntries], { tsconfig });
  expect(runtime.schemaSdl).toContain('enum SortedStatus {\n  ALPHA\n  ZULU\n}');
});
