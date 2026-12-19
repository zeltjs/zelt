import { buildSchema, isObjectType } from 'graphql';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import { createGraphqlExecutor, Query, Relation, ResolveMultiField, Resolver } from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

interface Entity {
  id: string;
}
interface Account extends Entity {
  name: string;
}
type AccountKey = Pick<Account, 'id'>;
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
  @Query() result(): Search {
    return { __typename: 'Projected', title: 'Found' };
  }
  @Query() nested(): { hit: Search } {
    return { hit: { __typename: 'Missing', reason: 'none' } };
  }
}

it('resolves only explicit references and lets Pick select direct fields, including union members', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  expect(runtime.models?.['Account']).toBeDefined();
  expect(runtime.models?.['Entity']).toBeUndefined();
  expect(runtime.schemaSdl).not.toContain('internal');
  const account = buildSchema(runtime.schemaSdl).getType('Account');
  expect(isObjectType(account) && Object.keys(account.getFields()).sort()).toEqual(['id', 'name']);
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
        summary { name }
        result { __typename ... on Projected { title } }
        nested { hit { __typename ... on Missing { reason } } }
      }`,
    }),
  ).toEqual({
    data: {
      account: { id: '1', name: 'User 1' },
      keyOnly: { id: '2' },
      selected: { name: 'Selected' },
      summary: { name: 'Summary' },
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
@Resolver()
class AliasedParent {
  @ResolveMultiField() details(row: AccountKey): Pick<Account, 'name'> {
    return { name: row.id };
  }
}
@Resolver()
class AliasedSupply {
  @ResolveMultiField() details(row: Pick<Account, 'id'>): Summary {
    return { name: row.id };
  }
}
@Resolver()
class AliasedRelation {
  @Relation() owner(row: AccountKey): Ref {
    return row;
  }
}
const rejected: readonly [GraphqlResolverClass, string][] = [
  [AliasedParent, 'write Pick<Model, keys> directly'],
  [AliasedSupply, 'write Pick<Model, keys> directly'],
  [AliasedRelation, 'write Pick<Model, keys> directly'],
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

@Resolver()
class ThenableAccount {
  @Query() account(): ModelRef<Account> {
    return { id: '1' };
  }
  @ResolveMultiField() details(row: Pick<Account, 'id'>): PromiseLike<Pick<Account, 'name'>> {
    const result = Promise.resolve({ name: `User ${row.id}` });
    // biome-ignore lint/suspicious/noThenProperty: Exercise a non-native PromiseLike.
    return { then: result.then.bind(result) };
  }
}
it('awaits a declared PromiseLike provider after a prebuilt round trip', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([ThenableAccount], { tsconfig });
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('Invalid generated prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers: [ThenableAccount],
    resolveResolver: () => new ThenableAccount(),
  });
  expect(await execute({ query: '{account{name}}' })).toEqual({
    data: { account: { name: 'User 1' } },
  });
});

@Resolver()
class MixedAccount {
  @Query() accounts(): ModelRef<Account>[] {
    return [{ id: 'sync' }, { id: 'async' }];
  }
  @ResolveMultiField()
  details(row: Pick<Account, 'id'>): Pick<Account, 'name'> | Promise<Pick<Account, 'name'>> {
    if (row.id === 'async') return Promise.resolve({ name: 'resolved' });
    const data = Object.defineProperty({ name: 'immediate' }, 'then', {
      get() {
        throw new Error('unselected then');
      },
    });
    return data;
  }
}
it('reads mixed results per invocation without observing an unselected then getter', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([MixedAccount], { tsconfig });
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('Invalid generated prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers: [MixedAccount],
    resolveResolver: () => new MixedAccount(),
  });
  expect(await execute({ query: '{accounts{name}}' })).toEqual({
    data: { accounts: [{ name: 'immediate' }, { name: 'resolved' }] },
  });
});

it('rejects a provider cycle both in serialized and direct runtime inputs', async () => {
  const generated = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  const account = generated.models?.['Account'];
  if (account?.kind !== 'grouped') throw new Error('Expected Account providers');
  const runtime = {
    ...generated,
    models: {
      Account: {
        ...account,
        providers: account.providers.map((provider) => ({ ...provider, dependencies: ['name'] })),
      },
    },
  };
  expect(
    parseGraphqlPrebuiltEntry(JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' }))),
  ).toBeUndefined();
  expect(() =>
    createGraphqlExecutor({
      runtime,
      resolvers: [Accounts],
      resolveResolver: () => new Accounts(),
    }),
  ).toThrow('Invalid GraphQL model manifest');
});

it.each([
  ['Account', 'name'],
  ['Account', 'id'],
  ['Query', 'account'],
])('rejects a direct binding overriding %s.%s', async (owner, field) => {
  const runtime = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  const invalid = {
    ...runtime,
    bindings: {
      ...runtime.bindings,
      [owner]: {
        ...(owner === 'Query' ? runtime.bindings.Query : {}),
        [field]: { resolver: 'Accounts', method: 'selected' },
      },
    },
  };
  expect(
    parseGraphqlPrebuiltEntry(
      JSON.parse(JSON.stringify({ runtime: invalid, resolversHash: 'test' })),
    ),
  ).toBeUndefined();
  expect(() =>
    createGraphqlExecutor({
      runtime: invalid,
      resolvers: [Accounts],
      resolveResolver: () => new Accounts(),
    }),
  ).toThrow(/binding/i);
});

it('rejects enum metadata for ordinary model values', async () => {
  const generated = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  expect(() =>
    createGraphqlExecutor({
      runtime: { ...generated, enums: { Account: ['name', 'id'] } },
      resolvers: [Accounts],
      resolveResolver: () => new Accounts(),
    }),
  ).toThrow(/enum definition/);
});

it.each(['customScalar', 'object', 'enum'] as const)(
  'rejects a String property disguised as %s before execution',
  async (kind) => {
    const generated = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
    const model = generated.models?.['Account'];
    if (!model) throw new Error('missing Account');
    const properties = model.properties.map((p) =>
      p.name === 'name' ? { ...p, value: { ...p.value, type: { kind, name: 'String' } } } : p,
    );
    const entry = parseGraphqlPrebuiltEntry(
      JSON.parse(
        JSON.stringify({
          resolversHash: 'test',
          runtime: { ...generated, models: { Account: { ...model, properties } } },
        }),
      ),
    );
    if (!entry) throw new Error('invalid fixture');
    expect(() =>
      createGraphqlExecutor({
        runtime: entry.runtime,
        resolvers: [Accounts],
        resolveResolver: () => new Accounts(),
      }),
    ).toThrow('source type mismatch: Account.name');
  },
);
