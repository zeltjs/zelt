import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GqlOutput } from '../../index';
import { createGraphqlExecutor, gqlScalar, Query, ResolveMultiField, Resolver } from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const millis = gqlScalar('EpochMillis', { serialize: (n: number) => `ms:${n}` });
type EpochMillis = GqlOutput<typeof millis>;
type Slot = {
  id: string;
  $at: number;
  startAt: EpochMillis;
  history: readonly (EpochMillis | null)[];
  label: string;
};
@Resolver()
class Slots {
  readonly batches: string[][] = [];
  @Query()
  slots(): Pick<Slot, 'id'>[] {
    return [{ id: '1' }, { id: '2' }, { id: '1' }];
  }
  @Query()
  now(): EpochMillis {
    return 42;
  }
  @ResolveMultiField()
  source(row: Pick<Slot, 'id'>): Pick<Slot, '$at'> {
    return { $at: Number(row.id) };
  }
  @ResolveMultiField()
  times(
    rows: readonly Pick<Slot, 'id' | '$at'>[],
  ): ReadonlyMap<Slot['id'], Pick<Slot, 'startAt' | 'history'>> {
    this.batches.push(rows.map((row) => row.id));
    return new Map(rows.map(({ id, $at }) => [id, { startAt: $at, history: [$at, null] }]));
  }
  @ResolveMultiField()
  text(row: Pick<Slot, 'startAt'>): Pick<Slot, 'label'> {
    return { label: String(row.startAt) };
  }
}
it('uses model scalars through dependent batch providers and direct outputs', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Slots], {
    tsconfig,
    scalars: [millis],
  });
  expect(runtime.schemaSdl).toContain('startAt: EpochMillis!');
  expect(runtime.schemaSdl).toContain('history: [EpochMillis]!');
  const resolver = new Slots();
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Slots],
    resolveResolver: () => resolver,
  });
  expect(await execute({ query: '{ now slots { label startAt history } }' })).toMatchObject({
    data: {
      now: 'ms:42',
      slots: ['1', '2', '1'].map((id) => ({
        label: id,
        startAt: `ms:${id}`,
        history: [`ms:${id}`, null],
      })),
    },
  });
  expect(resolver.batches).toEqual([['1', '2']]);
}, 30000);
it('rejects missing scalar registration', async () => {
  await expect(generateGraphqlRuntimeForResolvers([Slots], { tsconfig })).rejects.toThrow(
    'EpochMillis is not registered',
  );
});
type Loop = readonly (Loop | null)[];
type Recursive = { id: string; list: Loop };
@Resolver()
class RecursiveResolver {
  @ResolveMultiField()
  load(_row: Pick<Recursive, 'id'>): Pick<Recursive, 'list'> {
    return { list: [] };
  }
}
it('rejects recursive nullable arrays without overflowing', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([RecursiveResolver], { tsconfig }),
  ).rejects.toThrow('unsupported public property Recursive.list');
});
class BaseQuery<T> {
  value(flag: true): T;
  value(flag?: false): T | null;
  @Query()
  value(_flag?: boolean): T | null {
    return null;
  }
}
@Resolver()
class Overloaded extends BaseQuery<string> {}
it('rejects inherited overloaded queries before generating SDL', async () => {
  await expect(generateGraphqlRuntimeForResolvers([Overloaded], { tsconfig })).rejects.toThrow(
    'overloaded @Query',
  );
});

class RefQuery<T extends { id: string }> {
  @Query()
  record(): Pick<T, 'id'> {
    throw new Error('not called');
  }
}
type RecordModel = { id: string; at: EpochMillis };
@Resolver()
class RecordResolver extends RefQuery<RecordModel> {
  @ResolveMultiField()
  stamp(_row: Pick<RecordModel, 'id'>): Pick<RecordModel, 'at'> {
    return { at: 10 };
  }
}
it('uses the concrete model of an inherited reference query', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([RecordResolver], {
    tsconfig,
    scalars: [millis],
  });
  expect(runtime.schemaSdl).toContain('record: RecordModel!');
  expect(runtime.schemaSdl).toContain('at: EpochMillis!');
});
it('rejects two codecs with the same scalar name', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([Slots], { tsconfig, scalars: [millis, millis] }),
  ).rejects.toThrow('Duplicate GraphQL scalar: EpochMillis');
});
