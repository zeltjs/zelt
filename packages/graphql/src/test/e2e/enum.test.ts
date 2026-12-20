import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { ModelRef } from '../../index';
import { createGraphqlExecutor, Query, ResolveMultiField, Resolver } from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

type State = '__proto__' | 'ordinary';
interface Entry {
  id: string;
  states: readonly (State | null)[];
  label: string;
}

@Resolver()
class Entries {
  @Query()
  state(): State {
    return '__proto__';
  }
  @Query()
  entry(): ModelRef<Entry> {
    return { id: 'e' };
  }
  @ResolveMultiField()
  states(_row: Pick<Entry, 'id'>): Pick<Entry, 'states'> {
    return { states: [null, '__proto__'] };
  }
  @ResolveMultiField()
  label(row: Pick<Entry, 'states'>): Pick<Entry, 'label'> {
    return { label: String(row.states[1]) };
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
  expect(await execute({ query: '{state entry{states label}}' })).toEqual({
    data: { state: 'PROTO', entry: { states: [null, 'PROTO'], label: '__proto__' } },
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
        entry: () => ({ id: 'e' }),
        states: () => ({ states: [null, state] }),
        label: () => ({ label: 'accepted' }),
      }),
    });
    expect((await execute({ query: '{state}' })).errors?.[0]?.message).toContain(
      'Invalid GraphQL enum value',
    );
    const result = await execute({ query: '{entry{states label}}' });
    expect(result.data).toEqual({ entry: { states: [null, null], label: 'accepted' } });
    expect(result.errors?.[0]?.path).toEqual(['entry', 'states', 1]);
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

@Resolver()
class PartialLists {
  @Query() labels(): (string | null)[] {
    return failingSecond('ok');
  }
  @Query() states(): (State | null)[] {
    return failingSecond<State>('ordinary');
  }
}
function failingSecond<T>(first: T): (T | null)[] {
  const values = [first, null];
  Object.defineProperty(values, 1, {
    get() {
      throw new Error('unavailable');
    },
  });
  return values;
}
it('isolates indexed getter failures for built-in scalar and enum arrays', async () => {
  const resolvers = [PartialLists];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new PartialLists(),
  });
  const result = await execute({ query: '{labels states}' });
  expect(result.data).toEqual({ labels: ['ok', null], states: ['ORDINARY', null] });
  expect(result.errors?.map((e) => e.path)).toEqual(
    expect.arrayContaining([
      ['labels', 1],
      ['states', 1],
    ]),
  );
});
