import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Result } from '@praha/byethrow';
import { buildSchema, GraphQLUnionType, getNamedType } from 'graphql';
import { expect, it } from 'vitest';
import type { GqlOutput } from './gql-scalar.lib';
import { gqlScalar } from './gql-scalar.lib';
import { generateGraphqlSdl } from './graphql-plugin.lib';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import { graphql, QueryData, Resolver } from './index';

type Account = { readonly id: string };
type Problem = { readonly code: string };
type Pet = Cat | Dog;
type Cat = { readonly meow: string };
type Dog = { readonly bark: string };
type Money = { readonly cents: number };

export const Cents = gqlScalar<Money>('Cents', { serialize: (money) => money.cents });
export const Dollars = gqlScalar<Money>('Dollars', { serialize: (money) => money.cents / 100 });

@Resolver()
class Accounts {
  @QueryData()
  account(): Result.ResultAsync<Account, Problem> {
    return Promise.resolve(Result.succeed({ id: 'account-1' }));
  }

  @QueryData()
  denied(): Result.Result<Account, Problem> {
    return Result.fail({ code: 'DENIED' });
  }

  @QueryData()
  inferred() {
    return this.permitted() ? Result.succeed('ok') : Result.fail('bad');
  }

  private permitted(): boolean {
    return true;
  }

  @QueryData()
  absent(): Result.Result<Account, Problem> | null {
    return null;
  }

  @QueryData()
  pet(): Pet {
    return { meow: 'nyan' };
  }
}

@Resolver()
class SyncAccount {
  @QueryData()
  account(): Result.Result<Account, Problem> {
    return Result.succeed({ id: 'account-1' });
  }
}

@Resolver()
class WithExtraField {
  @QueryData()
  account(): Result.Result<Account, Problem> {
    const success = { ...Result.succeed({ id: 'account-1' }), error: { code: 'DEBUG' } };
    return success;
  }
}

type LocalSuccess = { type: 'Success'; value: string };
type LocalFailure = { type: 'Failure'; error: string };
type Lookalike = LocalSuccess | LocalFailure;

@Resolver()
class LookalikeResolver {
  @QueryData()
  status(): Lookalike {
    return { type: 'Success', value: 'ok' };
  }
}

@Resolver()
class ScalarAccount {
  @QueryData()
  amount(): Result.Result<GqlOutput<typeof Cents>, Problem> {
    return Result.succeed({ cents: 500 });
  }

  @QueryData()
  dollars(): Result.ResultAsync<GqlOutput<typeof Dollars>, Problem> {
    return Promise.resolve(Result.succeed({ cents: 975 }));
  }
}

const options = { tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)) };

it('projects real sync, async, inferred and nullable Byethrow results and keeps legacy union behavior', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([Accounts], options);
  const schema = buildSchema(runtime.schemaSdl);
  const member = (field: string, property: string): string => {
    const type = schema.getQueryType()?.getFields()[field]?.type;
    const union = type && getNamedType(type);
    expect(union).toBeInstanceOf(GraphQLUnionType);
    if (!(union instanceof GraphQLUnionType)) throw new Error(`Expected union for ${field}`);
    const variant = union.getTypes().find((type) => Object.hasOwn(type.getFields(), property));
    if (!variant) throw new Error(`Expected variant with ${property}`);
    return variant.name;
  };
  const query = `{
    account { ... on ${member('account', 'value')} { value { id } } }
    denied { ... on ${member('denied', 'error')} { error { code } } }
    inferred { ... on ${member('inferred', 'value')} { value } }
    absent { __typename }
    pet { __typename ... on Cat { meow } }
  }`;
  expect(runtime.schemaSdl).toContain('union Pet = Cat | Dog');
  expect(runtime.unions?.['Pet']).toEqual({ Cat: ['meow'], Dog: ['bark'] });
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers: [Accounts],
      resolveResolver: () => new Accounts(),
      request: { query },
    }),
  ).toEqual({
    data: {
      account: { value: { id: 'account-1' } },
      denied: { error: { code: 'DENIED' } },
      inferred: { value: 'ok' },
      absent: null,
      pet: { __typename: 'Cat', meow: 'nyan' },
    },
  });
});

it('executes a single annotated synchronous result using the existing union', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([SyncAccount], options);
  expect(runtime.schemaSdl).toContain('union Result = Success | Failure');
  const union = buildSchema(runtime.schemaSdl).getQueryType()?.getFields()['account']?.type;
  const named = union && getNamedType(union);
  if (!(named instanceof GraphQLUnionType)) throw new Error('Expected Result union');
  const member = named.getTypes().find((type) => Object.hasOwn(type.getFields(), 'value'));
  if (!member) throw new Error('Expected Success member');
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers: [SyncAccount],
      resolveResolver: () => new SyncAccount(),
      request: { query: `{ account { ... on ${member.name} { value { id } } } }` },
    }),
  ).toEqual({ data: { account: { value: { id: 'account-1' } } } });
});

it('keeps a directly written scalar payload', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([ScalarAccount], options);
  expect(runtime.schemaSdl).toContain('value: Cents!');
  expect(runtime.schemaSdl).toContain('value: Dollars!');
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers: [ScalarAccount],
      resolveResolver: () => new ScalarAccount(),
      request: {
        query:
          '{ amount { ... on Success { value } } dollars { ... on QueryDollarsResultSuccess { value } } }',
      },
    }),
  ).toEqual({ data: { amount: { value: 500 }, dollars: { value: 9.75 } } });
});

it('reads the generated manifest module and selects the result by the Byethrow tag', async () => {
  const root = resolve(__dirname, '../../../.tmp');
  await mkdir(root, { recursive: true });
  const cwd = await mkdtemp(join(root, 'zelt-graphql-result-'));
  try {
    const child = graphql({ path: '/graphql', resolvers: [WithExtraField] });
    await generateGraphqlSdl(
      { getControllers: () => child.blueprint().getControllers() },
      { cwd, ...options },
    );
    const modulePath = resolve(cwd, '.zelt/graphql/graphql.runtime.ts');
    const manifest: unknown = await import(/* @vite-ignore */ modulePath);
    if (!manifest || typeof manifest !== 'object' || !('graphqlPrebuilt' in manifest)) {
      throw new Error('Expected generated GraphQL prebuilt export');
    }
    const entry = parseGraphqlPrebuiltEntry(manifest.graphqlPrebuilt);
    if (!entry) throw new Error('Expected prebuilt manifest');
    expect(
      await executeGraphqlRequest({
        runtime: entry.runtime,
        resolvers: [WithExtraField],
        resolveResolver: () => new WithExtraField(),
        request: { query: '{ account { __typename ... on Success { value { id } } } }' },
      }),
    ).toEqual({ data: { account: { __typename: 'Success', value: { id: 'account-1' } } } });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it('preserves a user-defined union with the same tags', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([LookalikeResolver], options);
  expect(runtime.schemaSdl).toContain('union Lookalike = LocalSuccess | LocalFailure');
  expect(runtime.schemaSdl).not.toContain('QueryStatusResult');
});

type LabelResult = Result.Result<string, Problem>;
type CountResult = Result.Result<number, Problem>;

@Resolver()
class NamedResults {
  @QueryData()
  label(): LabelResult {
    return Result.succeed('label');
  }

  @QueryData()
  count(): CountResult {
    return Result.succeed(2);
  }
}

it('uses explicit TypeScript aliases for independent synchronous results', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([NamedResults], options);
  expect(runtime.schemaSdl).toContain(
    'union LabelResult = LabelResultSuccess | LabelResultFailure',
  );
  expect(runtime.schemaSdl).toContain(
    'union CountResult = CountResultSuccess | CountResultFailure',
  );
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers: [NamedResults],
      resolveResolver: () => new NamedResults(),
      request: {
        query:
          '{ label { ... on LabelResultSuccess { value } } count { ... on CountResultSuccess { value } } }',
      },
    }),
  ).toEqual({ data: { label: { value: 'label' }, count: { value: 2 } } });
});

@Resolver()
class CollidingResults {
  @QueryData()
  label(): Result.Result<string, Problem> {
    return Result.succeed('label');
  }

  @QueryData()
  count(): Result.Result<number, Problem> {
    return Result.succeed(2);
  }
}

it('reports incompatible bare Results that share a legacy SDL name', async () => {
  await expect(generateGraphqlRuntimeForResolvers([CollidingResults], options)).rejects.toThrow(
    /Result.*type alias/i,
  );
});
