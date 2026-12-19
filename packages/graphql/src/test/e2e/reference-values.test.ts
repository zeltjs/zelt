import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { ModelRef } from '../../index';
import { createGraphqlExecutor, Query, Relation, ResolveMultiField, Resolver } from '../../index';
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

it('keeps dependency objects intact and shares output IDs across positions for one operation', async () => {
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

it('distinguishes undefined from null for nullable reference elements', async () => {
  const child = { id: 'a', code: 'abc' };
  const refs = [child, null];
  Reflect.set(refs, 1, undefined);
  const execute = await setup(child, refs);
  const result = await execute({ query: '{row{title refs{id}}}' });
  expect(result.data).toEqual({ row: { title: 'OK', refs: [{ id: 'a' }, null] } });
  expect(result.errors?.map((error) => error.path)).toEqual([['row', 'refs', 1]]);
});
