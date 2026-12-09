import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Result } from '@praha/byethrow';
import { buildSchema, GraphQLBoolean, GraphQLString } from 'graphql';
import { afterEach, describe, expect, expectTypeOf, it } from 'vitest';
import { indexGqlScalars, isGqlScalar, parseGqlScalar } from './gql-scalar.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import { generateGraphqlSdl } from './graphql-plugin.lib';
import {
  createGraphqlExecution,
  createGraphqlExecutor,
  executeGraphqlRequest,
} from './graphql-runtime.lib';
import {
  generateGraphqlRuntimeForResolvers,
  generateSdlForResolvers,
} from './graphql-sdl-generator.lib';
import type { GqlOutput, ID } from './index';
import {
  gqlScalar,
  graphql,
  Mutation,
  Query,
  ResolveField,
  ResolveMultiField,
  Resolver,
} from './index';

const tsconfig = resolve(__dirname, '../tsconfig.json');

const workingDirectories: string[] = [];
const makeWorkingDirectory = async () => {
  const parent = resolve(__dirname, '../../../.tmp');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'graphql-scalars-'));
  workingDirectories.push(dir);
  return dir;
};

afterEach(async () => {
  await Promise.all(
    workingDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

type Amount = { readonly cents: number };

const MoneyScalar = gqlScalar('Money', {
  serialize: (value: Amount) => `$${(value.cents / 100).toFixed(2)}`,
});
const CentsScalar = gqlScalar('Cents', {
  serialize: (value: Amount) => value.cents,
});
const DollarsScalar = gqlScalar('Dollars', {
  serialize: (value: Amount) => value.cents / 100,
});
const ProductCodeScalar = gqlScalar('ProductCode', {
  serialize: (value: string) => `PRD:${value}`,
});
const SkuCodeScalar = gqlScalar('SkuCode', {
  serialize: (value: string) => `SKU:${value}`,
});
const _UnregisteredScalar = gqlScalar('Unregistered', {
  serialize: (value: string) => value,
});
const CustomIdInputScalar = gqlScalar('CustomToken', {
  serialize: (value: string) => value.toUpperCase(),
  parseValue: (raw: unknown) => String(raw).toLowerCase(),
});

type Money = GqlOutput<typeof MoneyScalar>;
type MoneyFor<_Tag> = GqlOutput<typeof MoneyScalar>;
type Maybe<T> = T | null;
type Cents = GqlOutput<typeof CentsScalar>;
type Dollars = GqlOutput<typeof DollarsScalar>;
type ProductCode = GqlOutput<typeof ProductCodeScalar>;
type SkuCode = GqlOutput<typeof SkuCodeScalar>;

type Problem = {
  kind: 'PROBLEM';
  readonly message: string;
};

type InvoiceLine = {
  readonly code: ProductCode;
  readonly sku: SkuCode;
  readonly unitCents: Cents;
  readonly totalDollars: Dollars;
  readonly discount?: Money;
  readonly breakdown: readonly Money[];
};

const makeMoney = (cents: number): Money => ({ cents });

@Resolver()
class DirectScalarResolver {
  @Query()
  directMoney(): MoneyFor<'invoice'> {
    return { cents: 1500 };
  }

  @Query()
  inferredMoney() {
    return makeMoney(2500);
  }

  @Query()
  optionalMoney(): Maybe<Money> {
    return null;
  }

  @Query()
  moneyList(): readonly Money[] {
    return [{ cents: 100 }, { cents: 200 }];
  }

  @Query()
  invoiceLine(): InvoiceLine {
    return {
      code: 'A1',
      sku: 'B2',
      unitCents: { cents: 500 },
      totalDollars: { cents: 500 },
      discount: { cents: 50 },
      breakdown: [{ cents: 450 }],
    };
  }

  @Query()
  moneyResult(): Result.Result<Money, Problem> {
    return Result.succeed({ cents: 999 });
  }

  @Query()
  centsResult(): Result.Result<Cents, Problem> {
    return Result.succeed({ cents: 420 });
  }

  @Query()
  dollarsResult(): Result.Result<Dollars, Problem> {
    return Result.succeed({ cents: 420 });
  }

  @Mutation()
  charge(): Money {
    return { cents: 775 };
  }
}

type CatalogItem = {
  readonly id: ID;
  readonly code: ProductCode;
  readonly price: Money;
  readonly computedSku: SkuCode;
  readonly computedPrice: Dollars;
};

@Resolver()
class ModelScalarResolver {
  @Query()
  catalogItem(): Pick<CatalogItem, 'id'> {
    return { id: 'item-1' };
  }

  @ResolveMultiField()
  loadItems(
    refs: readonly Pick<CatalogItem, 'id'>[],
  ): ReadonlyMap<CatalogItem['id'], Pick<CatalogItem, 'code' | 'price'>> {
    return new Map(refs.map(({ id }) => [id, { code: `code-${id}`, price: { cents: 1234 } }]));
  }

  @ResolveField()
  computedSku(item: Pick<CatalogItem, 'id'>): CatalogItem['computedSku'] {
    return `sku-${item.id}`;
  }

  @ResolveField()
  computedPrice(item: Pick<CatalogItem, 'id'>): CatalogItem['computedPrice'] {
    return { cents: item.id === 'item-1' ? 5000 : 1000 };
  }
}

type User = { readonly id: ID; readonly name: string };

const UserSummaryScalar = gqlScalar('UserSummary', {
  serialize: (value: { readonly user: User }) => value.user.name,
});

type Article = {
  readonly id: ID;
  readonly authorSummary: GqlOutput<typeof UserSummaryScalar>;
  readonly computedSummary: GqlOutput<typeof UserSummaryScalar>;
  readonly summaryBox: { readonly summary: GqlOutput<typeof UserSummaryScalar> };
};

@Resolver()
class ArticleResolver {
  @Query()
  article(): Pick<Article, 'id'> {
    return { id: 'article-1' };
  }

  @Query()
  user(): Pick<User, 'id'> {
    return { id: 'user-1' };
  }

  @ResolveMultiField()
  loadUsers(refs: readonly Pick<User, 'id'>[]): ReadonlyMap<ID, Pick<User, 'name'>> {
    return new Map(refs.map(({ id }) => [id, { name: 'Aya' }]));
  }

  @ResolveMultiField()
  loadArticles(
    refs: readonly Pick<Article, 'id'>[],
  ): ReadonlyMap<ID, Pick<Article, 'authorSummary' | 'summaryBox'>> {
    return new Map(
      refs.map(({ id }) => {
        const summary = { user: { id: 'user-1', name: 'Aya' } };
        return [id, { authorSummary: summary, summaryBox: { summary } }];
      }),
    );
  }

  @ResolveField()
  computedSummary(article: Pick<Article, 'id'>): Article['computedSummary'] {
    return { user: { id: 'user-1', name: `Author of ${article.id}` } };
  }
}

@Resolver()
class BuiltInScalarResolver {
  @Query()
  name(): string {
    return 'Aya';
  }

  @Query()
  active(): boolean {
    return true;
  }
}

const rawScalar = (name: string) => ({
  kind: 'zelt.graphql.scalar' as const,
  name,
  codec: { serialize: () => 'unexpected output' },
});

@Resolver()
class UnregisteredDirectResolver {
  @Query()
  secret(): GqlOutput<typeof _UnregisteredScalar> {
    return 'hidden';
  }
}

type ModelWithUnregistered = {
  readonly id: ID;
  readonly secret: GqlOutput<typeof _UnregisteredScalar>;
};

@Resolver()
class UnregisteredModelResolver {
  @Query()
  entry(): Pick<ModelWithUnregistered, 'id'> {
    return { id: 'e1' };
  }

  @ResolveMultiField()
  load(
    refs: readonly Pick<ModelWithUnregistered, 'id'>[],
  ): ReadonlyMap<ModelWithUnregistered['id'], Pick<ModelWithUnregistered, 'secret'>> {
    return new Map(refs.map(({ id }) => [id, { secret: `s-${id}` }]));
  }
}

@Resolver()
class TwoScalarsConflictResolver {
  @Query()
  bad(): Cents & Dollars {
    return { cents: 1 } as Cents & Dollars;
  }
}

@Resolver()
class IdAndScalarConflictResolver {
  @Query()
  bad(): ID & ProductCode {
    return 'abc' as ID & ProductCode;
  }
}

@Resolver()
class ExtraPropScalarResolver {
  @Query()
  bad(): Money & { readonly extra: string } {
    return { cents: 100, extra: 'dropped' };
  }
}

type BrokenDeepMap<T> = {
  readonly [K in keyof T]: BrokenDeepMap<T[K]>;
};

@Resolver()
class RewrittenMarkerResolver {
  @Query()
  bad(): BrokenDeepMap<Money> {
    return { cents: 100 } as unknown as BrokenDeepMap<Money>;
  }
}

const AnyCodecScalar = gqlScalar('AnyVal', {
  serialize: (value: ReturnType<typeof JSON.parse>) => value,
});

@Resolver()
class AnyCodecScalarResolver {
  @Query()
  bad(): GqlOutput<typeof AnyCodecScalar> {
    return 'anything';
  }
}

type ForgedAnyMarker = string & {
  __zeltGraphqlScalar?: { name: 'ForgedAny'; readonly value: typeof JSON.parse };
};

@Resolver()
class ForgedAnyMarkerResolver {
  @Query()
  bad(): ForgedAnyMarker {
    return 'anything';
  }
}

type NormalBox = { kind: 'BOX'; readonly label: string };

@Resolver()
class BrokenMarkerInUnionResolver {
  @Query()
  bad(): NormalBox | (Money & { readonly extra: string }) {
    return { kind: 'BOX', label: 'ok' };
  }
}

type PatternRecord = { readonly [key: `x-${string}`]: string };

const PatternRecordScalar = gqlScalar('PatternRecord', {
  serialize: (value: PatternRecord) => value['x-key'],
});

@Resolver()
class PatternRecordResolver {
  @Query()
  accepted(): GqlOutput<typeof PatternRecordScalar> & { readonly 'x-key': string } {
    return { 'x-key': 'value' };
  }
}

const _SameNameStringScalar = gqlScalar('Money', {
  serialize: (value: string) => value,
});

@Resolver()
class ConflictingValueTypeResolver {
  @Query()
  a(): Money {
    return { cents: 10 };
  }

  @Query()
  b(): GqlOutput<typeof _SameNameStringScalar> {
    return 'ten';
  }
}

describe('type-level custom scalar markers', () => {
  it('converts direct queries, mutations, nested objects, lists, nullables, inferred types, Result, and twin scalars', async () => {
    const scalars = [
      MoneyScalar,
      CentsScalar,
      DollarsScalar,
      ProductCodeScalar,
      SkuCodeScalar,
    ] as const;

    const runtime = await generateGraphqlRuntimeForResolvers([DirectScalarResolver], {
      tsconfig,
      scalars,
    });

    expect(() => buildSchema(runtime.schemaSdl)).not.toThrow();
    expect(runtime.scalarNames).toEqual(['Cents', 'Dollars', 'Money', 'ProductCode', 'SkuCode']);
    expect(runtime.schemaSdl).toContain('scalar Cents');
    expect(runtime.schemaSdl).toContain('scalar Dollars');
    expect(runtime.schemaSdl).toContain('scalar Money');
    expect(runtime.schemaSdl).toContain('scalar ProductCode');
    expect(runtime.schemaSdl).toContain('scalar SkuCode');
    expect(runtime.schemaSdl).toContain('directMoney: Money!');
    expect(runtime.schemaSdl).toContain('inferredMoney: Money!');
    expect(runtime.schemaSdl).toContain('optionalMoney: Money\n');
    expect(runtime.schemaSdl).toContain('moneyList: [Money!]!');
    expect(runtime.schemaSdl).toContain('charge: Money!');
    expect(runtime.schemaSdl).toContain(`type InvoiceLine {
  code: ProductCode!
  sku: SkuCode!
  unitCents: Cents!
  totalDollars: Dollars!
  discount: Money
  breakdown: [Money!]!
}`);
    expect(runtime.schemaSdl).toContain('union ResultMoneyProblem = FailureProblem | SuccessMoney');
    expect(runtime.schemaSdl).toContain('union ResultCentsProblem = FailureProblem | SuccessCents');
    expect(runtime.schemaSdl).toContain(
      'union ResultDollarsProblem = FailureProblem | SuccessDollars',
    );
    expect(runtime.schemaSdl).toContain(
      'type SuccessMoney {\n  type: SuccessMoneyType!\n  value: Money!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'type SuccessCents {\n  type: SuccessCentsType!\n  value: Cents!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'type SuccessDollars {\n  type: SuccessDollarsType!\n  value: Dollars!\n}',
    );

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [DirectScalarResolver],
      scalars,
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `{
          directMoney
          inferredMoney
          optionalMoney
          moneyList
          invoiceLine { code sku unitCents totalDollars discount breakdown }
          moneyResult { __typename ... on SuccessMoney { type value } }
          centsResult { __typename ... on SuccessCents { type value } }
          dollarsResult { __typename ... on SuccessDollars { type value } }
        }`,
      },
    });

    expect(result).toEqual({
      data: {
        directMoney: '$15.00',
        inferredMoney: '$25.00',
        optionalMoney: null,
        moneyList: ['$1.00', '$2.00'],
        invoiceLine: {
          code: 'PRD:A1',
          sku: 'SKU:B2',
          unitCents: 500,
          totalDollars: 5,
          discount: '$0.50',
          breakdown: ['$4.50'],
        },
        moneyResult: { __typename: 'SuccessMoney', type: 'SUCCESS', value: '$9.99' },
        centsResult: { __typename: 'SuccessCents', type: 'SUCCESS', value: 420 },
        dollarsResult: { __typename: 'SuccessDollars', type: 'SUCCESS', value: 4.2 },
      },
    });

    const mutationResult = await executeGraphqlRequest({
      runtime,
      resolvers: [DirectScalarResolver],
      scalars,
      resolveResolver: (Cls) => new Cls(),
      request: { query: 'mutation { charge }' },
    });
    expect(mutationResult).toEqual({ data: { charge: '$7.75' } });
  });

  it('supports string-backed and object-backed custom scalars on Model supplied properties and @ResolveField', async () => {
    const scalars = [ProductCodeScalar, MoneyScalar, SkuCodeScalar, DollarsScalar] as const;

    const runtime = await generateGraphqlRuntimeForResolvers([ModelScalarResolver], {
      tsconfig,
      scalars,
    });

    expect(runtime.scalarNames).toEqual(['Dollars', 'Money', 'ProductCode', 'SkuCode']);
    expect(runtime.schemaSdl).toContain(`type CatalogItem {
  id: ID!
  code: ProductCode!
  price: Money!
  computedSku: SkuCode!
  computedPrice: Dollars!
}`);

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [ModelScalarResolver],
      scalars,
      resolveResolver: (Cls) => new Cls(),
      request: { query: '{ catalogItem { id code price computedSku computedPrice } }' },
    });

    expect(result).toEqual({
      data: {
        catalogItem: {
          id: 'item-1',
          code: 'PRD:code-item-1',
          price: '$12.34',
          computedSku: 'SKU:sku-item-1',
          computedPrice: 50,
        },
      },
    });
  });

  it('fails at build time when a direct type or Model field uses an unregistered custom scalar', async () => {
    await expect(
      generateSdlForResolvers([UnregisteredDirectResolver], { tsconfig }),
    ).rejects.toThrow(/Unregistered.*not registered.*graphql\(\{ scalars/i);

    await expect(
      generateSdlForResolvers([UnregisteredModelResolver], { tsconfig }),
    ).rejects.toThrow(/Unregistered.*not registered.*graphql\(\{ scalars/i);
  });

  it('fails at runtime startup when runtime.scalarNames lists a scalar omitted from scalars', () => {
    const runtime = {
      schemaSdl: 'scalar Money\ntype Query { amount: Money! }\n',
      bindings: { Query: { amount: { resolver: 'DirectScalarResolver', method: 'directMoney' } } },
      scalarNames: ['Money'],
    };

    expect(() =>
      createGraphqlExecutor({
        runtime,
        resolvers: [DirectScalarResolver],
        resolveResolver: (Cls) => new Cls(),
      }),
    ).toThrow(/Money.*not registered.*graphql\(\{ scalars/i);
  });

  it('attaches serialize and parseValue for registered scalars on schema-first schemas too', () => {
    const execution = createGraphqlExecution({
      runtime: {
        schemaSdl: 'scalar CustomToken\ntype Query { token: CustomToken! }\n',
        bindings: {},
      },
      resolvers: [],
      scalars: [CustomIdInputScalar],
      resolveResolver: (Cls) => new Cls(),
    });
    const scalar = execution.schema.getType('CustomToken');
    expect(scalar).toBeDefined();
    if (!scalar || !('serialize' in scalar) || !('parseValue' in scalar)) {
      throw new Error('expected scalar type');
    }
    expect(scalar.serialize('abc')).toBe('ABC');
    expect(scalar.parseValue('ABC')).toBe('abc');
  });

  it('validates scalar values and rejects duplicate registrations via indexGqlScalars and graphql()', () => {
    expect(isGqlScalar(MoneyScalar)).toBe(true);
    expect(isGqlScalar({ kind: 'wrong' })).toBe(false);
    expect(parseGqlScalar(MoneyScalar)?.name).toBe('Money');
    expect(
      parseGqlScalar({ kind: 'zelt.graphql.scalar', name: 'ID', codec: { serialize: () => '' } }),
    ).toBeUndefined();

    expect(() => indexGqlScalars(['not-a-scalar'])).toThrow(/gqlScalar\(\)/);
    expect(() => indexGqlScalars([MoneyScalar, MoneyScalar])).toThrow(/registered twice/);

    const lowerId = gqlScalar('id', { serialize: (value: string) => value });
    expect([...indexGqlScalars([lowerId]).keys()]).toEqual(['Id']);

    const lowerMoney = gqlScalar('money', { serialize: (v: Amount) => v.cents });
    expect(() => indexGqlScalars([MoneyScalar, lowerMoney])).toThrow(
      /GraphQL scalar Money is registered twice \(Money and money\)/,
    );
    expect(() =>
      graphql({
        path: '/graphql',
        resolvers: [DirectScalarResolver],
        scalars: [MoneyScalar, lowerMoney],
      }),
    ).toThrow(/registered twice/);
  });

  it('serializes properties admitted by a template literal index signature', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([PatternRecordResolver], {
      tsconfig,
      scalars: [PatternRecordScalar],
    });
    expect(runtime.schemaSdl).toContain('accepted: PatternRecord!');
    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [PatternRecordResolver],
      scalars: [PatternRecordScalar],
      resolveResolver: (Cls) => new Cls(),
      request: { query: '{ accepted }' },
    });
    expect(result).toEqual({ data: { accepted: 'value' } });
  });

  it('rejects broken scalar markers (conflicts, extra props, rewritten markers, any value type, broken union member, value-type conflict)', async () => {
    await expect(
      generateSdlForResolvers([TwoScalarsConflictResolver], {
        tsconfig,
        scalars: [CentsScalar, DollarsScalar],
      }),
    ).rejects.toThrow(/scalar marker conflict/i);

    await expect(
      generateSdlForResolvers([IdAndScalarConflictResolver], {
        tsconfig,
        scalars: [ProductCodeScalar],
      }),
    ).rejects.toThrow(/scalar marker conflict/i);

    await expect(
      generateSdlForResolvers([ExtraPropScalarResolver], {
        tsconfig,
        scalars: [MoneyScalar],
      }),
    ).rejects.toThrow(/declares extra/i);

    await expect(
      generateSdlForResolvers([RewrittenMarkerResolver], {
        tsconfig,
        scalars: [MoneyScalar],
      }),
    ).rejects.toThrow(/scalar marker is broken/i);

    await expect(
      generateSdlForResolvers([AnyCodecScalarResolver], {
        tsconfig,
        scalars: [AnyCodecScalar],
      }),
    ).rejects.toThrow(/any/i);

    await expect(generateSdlForResolvers([ForgedAnyMarkerResolver], { tsconfig })).rejects.toThrow(
      /cannot use 'any'/i,
    );

    await expect(
      generateSdlForResolvers([BrokenMarkerInUnionResolver], {
        tsconfig,
        scalars: [MoneyScalar],
      }),
    ).rejects.toThrow(/declares extra/i);

    await expect(
      generateSdlForResolvers([ConflictingValueTypeResolver], {
        tsconfig,
        scalars: [MoneyScalar],
      }),
    ).rejects.toThrow(/scalar name conflict for Money/i);
  });

  it('excludes built-in, root, empty and introspection names from gqlScalar', () => {
    type Reserved =
      | 'String'
      | 'Int'
      | 'Float'
      | 'Boolean'
      | 'ID'
      | 'Query'
      | 'Mutation'
      | 'Subscription';
    type Invalid = Reserved | Lowercase<Exclude<Reserved, 'ID'>> | 'iD' | '' | '__Custom';
    expectTypeOf<Parameters<typeof gqlScalar<Invalid, string>>[0]>().toBeNever();
  });

  it.each(['String', 'Boolean', 'float', 'I-D', 'Query', '__Custom', '---', '123', ''])(
    'rejects the custom scalar name %j at registration',
    (name) => {
      expect(() => indexGqlScalars([rawScalar(name)])).toThrow(
        /GraphQL scalar name.*(?:reserved|invalid).*choose a different name/i,
      );
    },
  );

  it('preserves built-in serialization in an existing executor after a rejected registration', async () => {
    const options = {
      runtime: {
        schemaSdl: 'type Query { name: String!, active: Boolean! }',
        bindings: {
          Query: {
            name: { resolver: 'BuiltInScalarResolver', method: 'name' },
            active: { resolver: 'BuiltInScalarResolver', method: 'active' },
          },
        },
      },
      resolvers: [BuiltInScalarResolver],
      resolveResolver: (Cls: GraphqlResolverClass) => new Cls(),
    };
    const query = { query: '{ name active }' };
    const execute = createGraphqlExecutor(options);
    const expected = { data: { name: 'Aya', active: true } };
    const builtIns = [GraphQLString, GraphQLBoolean].map((type) => ({
      type,
      serialize: type.serialize,
      coerceOutputValue: type.coerceOutputValue,
    }));

    try {
      await expect(execute(query)).resolves.toEqual(expected);
      expect
        .soft(() =>
          createGraphqlExecutor({
            ...options,
            scalars: [rawScalar('String'), rawScalar('Boolean')],
          }),
        )
        .toThrow(/reserved/i);
      await expect(execute(query)).resolves.toEqual(expected);
    } finally {
      for (const { type, serialize, coerceOutputValue } of builtIns) {
        Object.assign(type, { serialize, coerceOutputValue });
      }
    }
  });

  it('serializes supplied and computed scalars whose value contains a discovered Model', async () => {
    const resolvers = [ArticleResolver];
    const scalars = [UserSummaryScalar];
    const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig, scalars });
    expect(runtime.schemaSdl).toContain('authorSummary: UserSummary!');
    expect(runtime.schemaSdl).toContain('computedSummary: UserSummary!');
    expect(runtime.schemaSdl).toContain('summary: UserSummary!');

    await expect(
      executeGraphqlRequest({
        runtime,
        resolvers,
        scalars,
        resolveResolver: (Cls) => new Cls(),
        request: {
          query:
            '{ article { authorSummary computedSummary summaryBox { summary } } user { name } }',
        },
      }),
    ).resolves.toEqual({
      data: {
        article: {
          authorSummary: 'Aya',
          computedSummary: 'Author of article-1',
          summaryBox: { summary: 'Aya' },
        },
        user: { name: 'Aya' },
      },
    });
  });

  it.each([
    'type Money { cents: Float! } type Query { amount: Money! }',
    'type Query { amount: Float! }',
  ])('rejects a manifest scalar that is absent or declared as an object in %s', (schemaSdl) => {
    expect(() =>
      createGraphqlExecutor({
        runtime: { schemaSdl, bindings: {}, scalarNames: ['Money'] },
        resolvers: [],
        scalars: [MoneyScalar],
        resolveResolver: (Cls) => new Cls(),
      }),
    ).toThrow(/manifest scalar "Money" is not declared as a custom scalar in schemaSdl/);
  });

  it.each([{}, { scalarNames: [] }])(
    'rejects an unregistered SDL scalar with manifest fields %j',
    (manifest) => {
      expect(() =>
        createGraphqlExecutor({
          runtime: {
            schemaSdl: 'scalar Money\ntype Query { amount: Money! }',
            bindings: {},
            ...manifest,
          },
          resolvers: [],
          resolveResolver: (Cls) => new Cls(),
        }),
      ).toThrow(/Money is declared in the schema and is not registered/);
    },
  );

  it('accepts repeated endpoint declarations with the same scalars in different orders', async () => {
    const cwd = await makeWorkingDirectory();
    const endpoint = { path: '/graphql', resolvers: [ModelScalarResolver] };
    const scalars = [ProductCodeScalar, MoneyScalar, SkuCodeScalar, DollarsScalar];
    const first = graphql({ ...endpoint, scalars });
    const second = graphql({ ...endpoint, scalars: scalars.toReversed() });
    const getControllers = () =>
      [first, second].flatMap((child) => child.blueprint().getControllers());

    await expect(generateGraphqlSdl({ getControllers }, { cwd, tsconfig })).resolves.toMatchObject({
      changed: true,
    });
  });

  it('writes pure-JSON runtime modules with zero imports and sorted scalarNames', async () => {
    const cwd = await makeWorkingDirectory();
    const child = graphql({
      path: '/graphql',
      resolvers: [DirectScalarResolver],
      scalars: [SkuCodeScalar, MoneyScalar, DollarsScalar, CentsScalar, ProductCodeScalar],
    });

    await generateGraphqlSdl(
      { getControllers: () => child.blueprint().getControllers() },
      { cwd, tsconfig },
    );

    const runtimeFile = resolve(cwd, '.zelt/graphql/graphql.runtime.ts');
    const content = await readFile(runtimeFile, 'utf8');
    expect(content).not.toMatch(/^\s*import\b/m);
    expect(content).toContain(
      '"scalarNames": [\n    "Cents",\n    "Dollars",\n    "Money",\n    "ProductCode",\n    "SkuCode"\n  ]',
    );
  });
});
