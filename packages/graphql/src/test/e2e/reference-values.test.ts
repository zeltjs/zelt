import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { ModelRef } from '../../index';
import {
  createGraphqlExecutor,
  Mutation,
  Query,
  Relation,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

type Child = { id: string };
type Ref = ModelRef<Child> & { code: string };
type Row = {
  id: string;
  title: string;
  child: Ref;
  info: { owner: Ref };
  refs: (Ref | null)[];
  label: string;
  friend: Child;
};

@Resolver()
class Rows {
  constructor(
    readonly child: Ref,
    readonly refs: (Ref | null)[],
  ) {}
  @Query() row(): ModelRef<Row> {
    return { id: 'r' };
  }
  @ResolveMultiField() load(_row: Pick<Row, 'id'>): Pick<Row, 'title' | 'child' | 'info' | 'refs'> {
    return { title: 'OK', child: this.child, info: { owner: this.child }, refs: this.refs };
  }
  @ResolveMultiField() describe(row: Pick<Row, 'child' | 'info' | 'refs'>): Pick<Row, 'label'> {
    return {
      label: [
        row.child === this.child,
        row.refs === this.refs,
        row.child.code.toUpperCase(),
        row.info.owner.code,
        row.refs[0]?.code,
      ].join('/'),
    };
  }
  @Relation() friend(row: Pick<Row, 'child'>): ModelRef<Child> {
    return row.child;
  }
}

const setup = async (child: Ref, refs: (Ref | null)[]) => {
  const resolvers = [Rows];
  const generated = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: generated, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('missing prebuilt');
  return createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers,
    resolveResolver: () => new Rows(child, refs),
  });
};

it('keeps dependency objects intact and shares output IDs across positions under one root field', async () => {
  let reads = 0;
  const child = {
    code: 'abc',
    get id() {
      return String(++reads);
    },
  };
  const execute = await setup(child, [child]);
  expect(await execute({ query: '{ row { label } }' })).toEqual({
    data: { row: { label: 'true/true/ABC/abc/abc' } },
  });
  for (const id of ['1', '2']) {
    const ref = { id };
    const query =
      '{ row { child{id} info{owner{id}} copy:info{owner{id}} refs{id} friend{id} label } }';
    expect(await execute({ query })).toEqual({
      data: {
        row: {
          child: ref,
          info: { owner: ref },
          copy: { owner: ref },
          refs: [ref],
          friend: ref,
          label: 'true/true/ABC/abc/abc',
        },
      },
    });
  }
});

it('does not read unselected IDs and localizes failing ID getters to each selected list item', async () => {
  const good = { id: 'a', code: 'abc' };
  let reads = 0;
  const bad = {
    code: 'xyz',
    get id(): string {
      reads++;
      throw new Error('bad ID');
    },
  };
  const execute = await setup(bad, [good, bad, null]);
  expect(await execute({ query: '{row{title label}}' })).toEqual({
    data: { row: { title: 'OK', label: 'true/true/XYZ/xyz/abc' } },
  });
  expect(reads).toBe(0);
  const result = await execute({ query: '{row{title refs{id} other:refs{id}}}' });
  const refs = [{ id: 'a' }, null, null];
  expect(result.data).toEqual({ row: { title: 'OK', refs, other: refs } });
  expect(result.errors?.map((error) => error.path)).toEqual(
    expect.arrayContaining([
      ['row', 'refs', 1],
      ['row', 'other', 1],
    ]),
  );
  expect(reads).toBe(1);
});

it('uses GraphQL nullability for nullable reference elements', async () => {
  const child = { id: 'a', code: 'abc' };
  const refs = [child, null];
  Reflect.set(refs, 1, undefined);
  const execute = await setup(child, refs);
  const result = await execute({ query: '{row{title refs{id}}}' });
  expect(result.data).toEqual({ row: { title: 'OK', refs: [{ id: 'a' }, null] } });
  expect(result.errors).toBeUndefined();
});

it('isolates reference resolution across query aliases but shares merged selections', async () => {
  let reads = 0;
  const child = {
    code: 'abc',
    get id() {
      return String(++reads);
    },
  };
  const execute = await setup(child, [child]);
  const result = await execute({
    query: `{
    a: row { child { id } }
    a: row { info { owner { id } } }
    b: row { refs { id } friend { id } }
  }`,
  });
  expect(result.errors).toBeUndefined();
  expect(reads).toBe(2);
  expect(result.data).toMatchObject({
    a: { child: { id: expect.any(String) }, info: { owner: { id: expect.any(String) } } },
    b: { refs: [{ id: expect.any(String) }], friend: { id: expect.any(String) } },
  });
});

type Counter = { id: string; count: number };
@Resolver()
class Counters {
  count = 0;
  @Query() current(): ModelRef<Counter> {
    return { id: '1' };
  }
  @Mutation() increment(): ModelRef<Counter> {
    this.count++;
    return this.current();
  }
  @ResolveMultiField()
  load(rows: readonly Pick<Counter, 'id'>[]): ReadonlyMap<string, Pick<Counter, 'count'>> {
    return new Map(rows.map((row) => [row.id, { count: this.count }]));
  }
}

it('reads fresh model data for each serial mutation root', async () => {
  const resolvers = [Counters];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const counters = new Counters();
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => counters,
    allowMultipleMutations: true,
  });
  expect(await execute({ query: 'mutation { a:increment{count} b:increment{count} }' })).toEqual({
    data: { a: { count: 1 }, b: { count: 2 } },
  });
});

@Resolver()
class ParallelRoots {
  @Query()
  failure(): string {
    throw new Error('root failed');
  }

  @Query()
  async children(): Promise<readonly (ModelRef<Child> | null)[]> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    return [
      {
        get id(): string {
          throw new Error('late ID failure');
        },
      },
    ];
  }
}

it('handles a late list failure after a non-null sibling aborts the query', async () => {
  const resolvers = [ParallelRoots];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new ParallelRoots(),
  });
  const result = await execute({ query: '{failure children{id}}' });
  expect(result.data).toBeNull();
  expect(result.errors?.map((error) => error.path)).toEqual([['failure']]);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const selected = await execute({ query: '{children{id}}' });
  expect(selected.data).toEqual({ children: [null] });
  expect(selected.errors?.map((error) => error.path)).toEqual([['children', 0]]);
});

type Family = {
  id: string;
  parent: Child | undefined;
  relatives: readonly (Child | undefined)[];
  children: readonly Child[] | undefined;
};
@Resolver()
class Families {
  @Query() family(): ModelRef<Family> {
    return { id: 'F' };
  }
  @Relation() parent(_row: Pick<Family, 'id'>): ModelRef<Child> | null {
    return null;
  }
  @Relation() relatives(_row: Pick<Family, 'id'>): readonly (ModelRef<Child> | null)[] {
    return [null, { id: '2' }];
  }
  @Relation() children(_row: Pick<Family, 'id'>): readonly ModelRef<Child>[] | null {
    return null;
  }
}
it('maps missing relation values at the declared list level', async () => {
  const resolvers = [Families];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  expect(runtime.schemaSdl).toContain('relatives: [Child]!');
  expect(runtime.schemaSdl).toContain('children: [Child!]\n');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new Families(),
  });
  expect(await execute({ query: '{family{parent{id} relatives{id} children{id}}}' })).toEqual({
    data: { family: { parent: null, relatives: [null, { id: '2' }], children: null } },
  });
});
