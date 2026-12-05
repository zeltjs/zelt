import { resolve } from 'node:path';
import { Result } from '@praha/byethrow';
import { buildSchema, GraphQLUnionType, getNullableType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Query, QueryData, Resolver } from './index';
import type {
  CentsScalar as Cents,
  DollarsScalar as Dollars,
  Price,
} from './result-output-sample.lib';

type User = { readonly id: string };
type AppError = { readonly code: string };
type UserResult = Result.Result<User, AppError>;
type Identity<T> = T;
type DefaultBox<T = GqlOutput<typeof Cents>, U = T> = { readonly value: U };
type Nullable<T> = T | null;

@Resolver()
class UserResolver {
  @QueryData()
  user(): Result.ResultAsync<User, AppError> {
    const success = { ...Result.succeed({ id: 'u1' }), error: { code: 'DIAGNOSTIC' } };
    return Promise.resolve(success);
  }

  @Query()
  denied(): Result.Result<User, AppError> {
    return Result.fail({ code: 'DENIED' });
  }

  @Query()
  absent(): UserResult | null {
    return null;
  }
}

type Box<T, Kind extends string> = { readonly kind: Kind; readonly value?: T };
type EitherBox<L, R> = Box<R, 'right'> | Box<L, 'left'>;
type MoneyChoice = EitherBox<GqlOutput<typeof Cents>, GqlOutput<typeof Dollars>>;

class MoneyResolverBase<T> {
  constructor(private readonly amount: T) {}

  @Query()
  inherited(): Result.Result<T, AppError> {
    return Result.succeed(this.amount);
  }
}

@Resolver()
class MoneyResolver extends MoneyResolverBase<GqlOutput<typeof Cents>> {
  constructor() {
    super({ cents: 1100 });
  }

  @Query()
  cents(): Result.Result<Identity<GqlOutput<typeof Cents>>, AppError> {
    return Result.succeed({ cents: 500 });
  }

  @Query()
  dollars(): Result.Result<GqlOutput<typeof Dollars>, AppError> {
    return Result.succeed({ cents: 1299 });
  }

  @Query()
  price(): Result.ResultAsync<Price, AppError> {
    return Promise.resolve(Result.succeed({ amount: { cents: 920 } }));
  }

  @Query()
  left(): Result.Result<MoneyChoice, AppError> {
    return Result.succeed({ kind: 'left', value: { cents: 800 } });
  }

  @Query()
  right(): Result.Result<MoneyChoice, AppError> {
    return Result.succeed({ kind: 'right', value: { cents: 975 } });
  }

  @Query()
  defaultBox(): DefaultBox {
    return { value: { cents: 400 } };
  }

  @Query()
  nullable(): Nullable<GqlOutput<typeof Cents>> {
    return { cents: 620 };
  }
}

type Cat = { readonly id: string; readonly meow?: string };
type Dog = { readonly id: string; readonly bark?: string };
type Pet = Cat | Dog;
type RepeatedLabel = string | string;

@Resolver()
class PetResolver {
  @Query()
  pet(): Pet {
    return { id: '1', meow: 'nyan' };
  }

  @Query()
  label(): RepeatedLabel {
    return 'pet';
  }
}

type ResolverClass = new () => object;
const generate = (resolver: ResolverClass) =>
  generateGraphqlRuntimeForResolvers([resolver], {
    tsconfig: resolve(__dirname, '../tsconfig.json'),
  });

const unionMembers = (type: import('graphql').GraphQLOutputType | undefined) => {
  const namedType = type === undefined ? undefined : getNullableType(type);
  if (!(namedType instanceof GraphQLUnionType)) {
    throw new Error(`Expected GraphQL union, got ${String(type)}`);
  }
  return namedType.getTypes();
};

const resultMember = (
  schema: import('graphql').GraphQLSchema,
  field: string,
  key: 'value' | 'error',
) => {
  const type = schema.getQueryType()?.getFields()[field]?.type;
  const member = unionMembers(type).find((candidate) => key in candidate.getFields());
  if (!member) throw new Error(`Expected a union member with ${key} for ${field}`);
  return member;
};

const execute = (
  resolver: ResolverClass,
  runtime: Awaited<ReturnType<typeof generate>>,
  query: string,
) =>
  executeGraphqlRequest({
    runtime,
    resolvers: [resolver],
    resolveResolver: () => new resolver(),
    request: { query },
  });

describe('Byethrow resolver output', () => {
  it('publishes sync and async results and executes success, failure and null', async () => {
    const runtime = await generate(UserResolver);
    const entry = parseGraphqlPrebuiltEntry(
      JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
    );
    if (!entry) throw new Error('Expected generated manifest to survive serialization');
    const schema = buildSchema(entry.runtime.schemaSdl);
    const success = resultMember(schema, 'user', 'value');
    const failure = resultMember(schema, 'denied', 'error');
    expect(String(schema.getQueryType()?.getFields()['absent']?.type)).toBe('UserResult');

    expect(
      await execute(
        UserResolver,
        entry.runtime,
        `{
      user { ... on ${success.name} { value { id } } }
      denied { ... on ${failure.name} { error { code } } }
      absent { __typename }
    }`,
      ),
    ).toEqual({
      data: { user: { value: { id: 'u1' } }, denied: { error: { code: 'DENIED' } }, absent: null },
    });
  });

  it('preserves scalar identity through aliases, same-value codecs, and inherited methods', async () => {
    const runtime = await generate(MoneyResolver);
    const schema = buildSchema(runtime.schemaSdl);
    const cents = resultMember(schema, 'cents', 'value');
    const dollars = resultMember(schema, 'dollars', 'value');
    const inherited = resultMember(schema, 'inherited', 'value');
    const price = resultMember(schema, 'price', 'value');

    expect(String(cents.getFields()['value']?.type)).toBe('Cents!');
    expect(String(dollars.getFields()['value']?.type)).toBe('Dollars!');
    expect(String(inherited.getFields()['value']?.type)).toBe('Cents!');
    expect(String(schema.getQueryType()?.getFields()['nullable']?.type)).toBe('Cents');

    expect(
      await execute(
        MoneyResolver,
        runtime,
        `{
      cents { ... on ${cents.name} { value } }
      dollars { ... on ${dollars.name} { value } }
      inherited { ... on ${inherited.name} { value } }
      price { ... on ${price.name} { value { amount } } }
      defaultBox { value }
      nullable
    }`,
      ),
    ).toEqual({
      data: {
        cents: { value: 500 },
        dollars: { value: 12.99 },
        inherited: { value: 1100 },
        price: { value: { amount: 920 } },
        defaultBox: { value: 400 },
        nullable: 620,
      },
    });
  });

  it('retains scalar identity in two variants of the same generic declaration', async () => {
    const runtime = await generate(MoneyResolver);
    const schema = buildSchema(runtime.schemaSdl);
    const success = resultMember(schema, 'left', 'value');
    const boxes = unionMembers(success.getFields()['value']?.type);
    expect(boxes.map((box) => String(box.getFields()['value']?.type)).sort()).toEqual([
      'Cents',
      'Dollars',
    ]);

    const variants = boxes
      .map((box) => {
        const responseName = String(box.getFields()['value']?.type).toLowerCase();
        return `... on ${box.name} { ${responseName}: value }`;
      })
      .join(' ');
    const selection = `{ ... on ${success.name} { value { ${variants} } } }`;
    expect(
      await execute(MoneyResolver, runtime, `{ left ${selection} right ${selection} }`),
    ).toEqual({ data: { left: { value: { cents: 800 } }, right: { value: { dollars: 9.75 } } } });
  });

  it('keeps existing field-based SDL and executes legacy union manifests', async () => {
    const generated = await generate(PetResolver);
    expect(generated.schemaSdl).toContain('union Pet = Cat | Dog');
    expect(generated.schemaSdl).toContain('label: String!');
    expect(generated.unions).toEqual({ Pet: { Cat: ['id', 'meow'], Dog: ['id', 'bark'] } });

    const runtime = {
      schemaSdl: generated.schemaSdl,
      bindings: { Query: { pet: { resolver: 'PetResolver', method: 'pet' } } },
      unions: { Pet: { Cat: ['id', 'meow'], Dog: ['id', 'bark'] } },
    };
    const entry = parseGraphqlPrebuiltEntry({ runtime, resolversHash: 'test' });
    if (!entry) throw new Error('Expected legacy manifest to load');

    expect(
      await execute(PetResolver, entry.runtime, '{ pet { __typename ... on Cat { meow } } }'),
    ).toEqual({ data: { pet: { __typename: 'Cat', meow: 'nyan' } } });
  });
});
