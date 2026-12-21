import { buildSchema, isObjectType } from 'graphql';
import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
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
  @Query() wrapper(): { user: Ref; plain: { id: string }; rows: (Ref | null)[][]; optional?: Ref } {
    return { user: { id: '1' }, plain: { id: '1' }, rows: [[null, { id: '2' }]] };
  }
  @Mutation() save(): { user: Ref } {
    return { user: { id: '3' } };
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
])('rejects a direct binding overriding %s.%s', async (owner, field) => {
  const runtime = await generateGraphqlRuntimeForResolvers([Accounts], { tsconfig });
  const invalid = {
    ...runtime,
    bindings: {
      ...runtime.bindings,
      [owner]: {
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
      p.visibility === 'public' && p.name === 'name'
        ? { ...p, value: { ...p.value, type: { kind, name: 'String' } } }
        : p,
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

it('resolves only the declared references inside query and mutation results after a round trip', async () => {
  const resolvers = [Accounts, NestedRef];
  const generated = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: generated, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('missing prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers,
    resolveResolver: (r) => new r(),
  });
  expect(
    await execute({ query: '{wrapper{user{name} plain{id} rows{name} optional{id}}}' }),
  ).toEqual({
    data: {
      wrapper: {
        user: { name: 'User 1' },
        plain: { id: '1' },
        rows: [[null, { name: 'User 2' }]],
        optional: null,
      },
    },
  });
  expect(await execute({ query: 'mutation {save{user{name}}}' })).toEqual({
    data: { save: { user: { name: 'User 3' } } },
  });
  expect((await execute({ query: '{wrapper{plain{name}}}' })).errors?.[0]?.message).toContain(
    'Cannot query field',
  );
});

@Resolver()
class IdentityRows {
  @Query() wrapper(): { rows: ModelRef<Entity>[] } {
    return { rows: [{ id: 'a' }] };
  }
}

it('discovers models referenced only inside an output object', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([IdentityRows], { tsconfig });
  expect(runtime.schemaSdl).toContain('rows: [Entity!]!');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [IdentityRows],
    resolveResolver: () => new IdentityRows(),
  });
  expect(await execute({ query: '{ wrapper { rows { id } } }' })).toEqual({
    data: { wrapper: { rows: [{ id: 'a' }] } },
  });
});

it('checks the type of nested references against prebuilt metadata before execution', async () => {
  const resolvers = [IdentityRows];
  const generated = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const schemaSdl = generated.schemaSdl.replace('rows: [Entity!]!', 'rows: Entity');
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: { ...generated, schemaSdl }, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('missing prebuilt');
  expect(() =>
    createGraphqlExecutor({
      runtime: entry.runtime,
      resolvers,
      resolveResolver: () => new IdentityRows(),
    }),
  ).toThrow('reference type mismatch');
});

type SubscriptionRow = {
  id: string;
  account: ModelRef<Account>;
  info: { owner: ModelRef<Account> };
};
@Resolver()
class Subscriptions {
  @Query()
  subscription(): ModelRef<SubscriptionRow> {
    return { id: 's' };
  }

  @ResolveMultiField()
  details(_row: Pick<SubscriptionRow, 'id'>): Pick<SubscriptionRow, 'account' | 'info'> {
    return { account: { id: '1' }, info: { owner: { id: '2' } } };
  }
}

it('interprets references on provided fields and inside provided objects', async () => {
  const resolvers = [Accounts, Subscriptions];
  const generated = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: generated, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('invalid prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers,
    resolveResolver: (r) => new r(),
  });
  expect(await execute({ query: '{subscription{account{name} info{owner{name}}}}' })).toEqual({
    data: { subscription: { account: { name: 'User 1' }, info: { owner: { name: 'User 2' } } } },
  });
});

type Link = {
  id: string;
  child: ModelRef<Entity>;
  siblings: (ModelRef<Entity> | null)[];
  label: string;
};
@Resolver()
class Links {
  @Query() link(): ModelRef<Link> {
    return { id: 'link' };
  }

  @ResolveMultiField()
  load(_parent: Pick<Link, 'id'>): Pick<Link, 'child' | 'siblings'> {
    let reads = 0;
    return {
      child: {
        get id() {
          return String(++reads);
        },
      },
      siblings: [{ id: 'a' }, null],
    };
  }

  @ResolveMultiField()
  label(parent: Pick<Link, 'siblings'>): Pick<Link, 'label'> {
    return { label: String(parent.siblings.length) };
  }
}

it('reuses the supplied reference ID across aliases and isolates invalid list entries', async () => {
  const resolvers = [Links];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const execute = createGraphqlExecutor({ runtime, resolvers, resolveResolver: () => new Links() });
  expect(await execute({ query: '{link{child{id} copy:child{id}}}' })).toEqual({
    data: { link: { child: { id: '1' }, copy: { id: '1' } } },
  });
  const invalid = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => ({
      link: () => ({ id: 'link' }),
      load: () => ({ child: { id: 'b' }, siblings: [{ id: 'a' }, {}] }),
      label: () => ({ label: 'accepted' }),
    }),
  });
  const result = await invalid({ query: '{link{siblings{id}}}' });
  expect(result.data).toEqual({ link: { siblings: [{ id: 'a' }, null] } });
  expect(result.errors?.[0]?.path).toEqual(['link', 'siblings', 1]);
  expect((await invalid({ query: '{link{label}}' })).data).toEqual({ link: { label: 'accepted' } });
});

@Resolver()
class ExplicitReceiver {
  @Query() account(this: ExplicitReceiver): Ref {
    return { id: 'a' };
  }
  @ResolveMultiField() details(
    this: ExplicitReceiver,
    row: Pick<Account, 'id'>,
  ): Pick<Account, 'name'> {
    return { name: row.id };
  }
}
it('does not count a TypeScript this parameter as a resolver argument', async () => {
  const resolvers = [ExplicitReceiver];
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new ExplicitReceiver(),
  });
  expect(await execute({ query: '{account{name}}' })).toEqual({ data: { account: { name: 'a' } } });
});
@Resolver()
class RestBatch {
  @Query() account(): Ref {
    return { id: 'a' };
  }
  @ResolveMultiField() details(...rows: Pick<Account, 'id'>[]): Map<string, Pick<Account, 'name'>> {
    return new Map(rows.map((row) => [row.id, { name: row.id }]));
  }
}
it('requires a single parent array instead of variadic batch arguments', async () => {
  await expect(generateGraphqlRuntimeForResolvers([RestBatch], { tsconfig })).rejects.toThrow(
    'rest parameter',
  );
});

@Resolver()
class SharedRows {
  constructor(private readonly row: Account) {}
  @Query() account(): Ref {
    return this.row;
  }
  @ResolveMultiField() name(_row: Pick<Account, 'id'>): Pick<Account, 'name'> {
    return this.row;
  }
}
it('shares the ID of a reference also returned as the provider row', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([SharedRows], { tsconfig });
  let reads = 0;
  const resolver = new SharedRows({
    name: 'Ada',
    get id() {
      return String(++reads);
    },
  });
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [SharedRows],
    resolveResolver: () => resolver,
  });
  expect(await execute({ query: '{account{id name}}' })).toEqual({
    data: { account: { id: '1', name: 'Ada' } },
  });
  expect(reads).toBe(1);
});
