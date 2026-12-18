import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import {
  createGraphqlExecutor,
  Query,
  Relation,
  ResolveField,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

type Account = { id: string; name: string };
type Summary = Pick<Account, 'name'>;
type Ref = ModelRef<Account>;
type Raw = { __typename: 'Projected'; title: string; internal: boolean };
type Projected = Pick<Raw, '__typename' | 'title'>;
type Missing = { __typename: 'Missing'; reason: string };
type Search = Projected | Missing;

@Resolver()
class Accounts {
  @Query() account(): Ref {
    return { id: '1' };
  }
  @ResolveMultiField() details(row: Pick<Account, 'id'>): Pick<Account, 'name'> {
    return { name: `User ${row.id}` };
  }
  @Query() keyOnly(): Pick<Account, 'id'> {
    return { id: '2' };
  }
  @Query() selected(): Pick<Account, 'name'> {
    return { name: 'Selected' };
  }
  @Query() summary(): Summary {
    return { name: 'Summary' };
  }
  @ResolveField() greeting(parent: Summary): string {
    return `Hello ${parent.name}`;
  }
  @Query() result(): Search {
    return { __typename: 'Projected', title: 'Found' };
  }
  @Query() nested(): { hit: Search } {
    return { hit: { __typename: 'Missing', reason: 'none' } };
  }
}

it('resolves only explicit references and lets Pick select direct fields, including union members', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  expect(runtime.schemaSdl).not.toContain('internal');
  expect(runtime.schemaSdl).not.toContain('__zeltGraphqlModelRef');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Accounts],
    resolveResolver: () => new Accounts(),
  });
  expect(
    await execute({
      query: `{
        account { id name }
        keyOnly { id }
        selected { name }
        summary { name greeting }
        result { __typename ... on Projected { title } }
        nested { hit { __typename ... on Missing { reason } } }
      }`,
    }),
  ).toEqual({
    data: {
      account: { id: '1', name: 'User 1' },
      keyOnly: { id: '2' },
      selected: { name: 'Selected' },
      summary: { name: 'Summary', greeting: 'Hello Summary' },
      result: { __typename: 'Projected', title: 'Found' },
      nested: { hit: { __typename: 'Missing', reason: 'none' } },
    },
  });
  const invalid = await execute({ query: '{keyOnly{name}}' });
  expect(invalid.errors?.[0]?.message).toContain('Cannot query field "name"');
});

type Post = { id: string; author: Account };
@Resolver()
class OldRelation {
  @Relation() author(parent: Pick<Post, 'id'>): Pick<Account, 'id'> {
    return { id: parent.id };
  }
}
@Resolver()
class NestedRef {
  @Query() wrapper(): { user: Ref } {
    return { user: { id: '1' } };
  }
}
@Resolver()
class MixedRef {
  @Query() mixed(): Ref | Missing {
    return { id: '1' };
  }
}
@Resolver()
class BadProvider {
  @ResolveMultiField() load(_row: Pick<Account, 'id'>): Ref {
    return { id: '1' };
  }
}
const rejected: readonly [GraphqlResolverClass, string][] = [
  [OldRelation, 'must return ModelRef'],
  [NestedRef, 'ModelRef is only supported'],
  [MixedRef, 'unions containing ModelRef'],
  [BadProvider, 'provider result must be Pick'],
];
it.each(rejected)('rejects invalid reference contracts on %s', async (resolver, message) => {
  await expect(generateGraphqlRuntimeForResolvers([resolver], { tsconfig })).rejects.toThrow(
    message,
  );
});
