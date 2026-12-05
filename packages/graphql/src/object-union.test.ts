import { resolve } from 'node:path';

import { Result } from '@praha/byethrow';
import { describe, expect, it } from 'vitest';

import { executeGraphqlRequest } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput } from './index';
import { Query, Resolver } from './index';
import type { ResultMoneyScalar as Money, Price } from './result-scalar-sample.lib';

const options = { tsconfig: resolve(__dirname, '../tsconfig.json') };

type User = { readonly id: string };
type Post = { readonly title: string };
type AppError = { readonly code: string };
type UserPayload = Result.Result<User, AppError>;

type Cat = { readonly meow: string };
type Dog = { readonly bark: number };
type Pet = Cat | Dog;

type TextField = { kind: 'text'; readonly value: string };
type NumberField = { kind: 'number'; readonly value: number };
type Field = TextField | NumberField;

type Draft = { kind: 'post'; readonly body: string };
type Published = { kind: 'post'; readonly body: string; readonly url: string };

type Upload = { readonly file: string; readonly note?: string };
type Link = { readonly href: string; readonly note?: number };

type A = { readonly a: string };
type BC = { readonly bc: string };
type AB = { readonly ab: string };
type C = { readonly c: string };

@Resolver()
class ResultResolver {
  @Query()
  user(): Result.ResultAsync<User, AppError> {
    return Promise.resolve(Result.succeed({ id: 'u1' }));
  }

  @Query()
  post(): Result.Result<Post, AppError> {
    return Result.fail({ code: 'NOT_FOUND' });
  }

  @Query()
  me(): UserPayload | null {
    return Result.succeed({ id: 'me' });
  }
}

@Resolver()
class PetResolver {
  @Query()
  pet(): Promise<Pet> {
    return Promise.resolve({ meow: 'nyan' });
  }
}

@Resolver()
class FieldResolver {
  @Query()
  field(): Field {
    return { kind: 'number', value: 1 };
  }
}

@Resolver()
class AttachmentResolver {
  @Query()
  attachment(): Upload | Link {
    return { href: 'https://example.com' };
  }
}

@Resolver()
class OverlappingResolver {
  @Query()
  entry(): Draft | Published {
    return { kind: 'post', body: 'hi' };
  }
}

@Resolver()
class CollidingNameResolver {
  @Query()
  left(): Result.Result<A, BC> {
    return Result.succeed({ a: 'a' });
  }

  @Query()
  right(): Result.Result<AB, C> {
    return Result.succeed({ ab: 'ab' });
  }
}

type Identity<T> = T;
type DefaultBox<T = GqlOutput<typeof Money>, Value = T> = { readonly value: Value };
type Nullable<T> = T | null;

@Resolver()
class ScalarResultResolver {
  @Query()
  price(): Result.ResultAsync<Price, AppError> {
    return Promise.resolve(Result.succeed({ amount: { cents: 1299 } }));
  }

  @Query()
  total(): Result.Result<Identity<GqlOutput<typeof Money>>, AppError> {
    return Result.succeed({ cents: 500 });
  }

  @Query()
  defaultBox(): DefaultBox {
    return { value: { cents: 700 } };
  }

  @Query()
  nullable(): Nullable<GqlOutput<typeof Money>> {
    return { cents: 800 };
  }

  @Query()
  maybeTotal(): Result.Result<GqlOutput<typeof Money>, AppError> | null {
    return Result.succeed({ cents: 900 });
  }
}

@Resolver()
class AnonymousArgumentResolver {
  @Query()
  total(): Result.Result<{ readonly cents: number }, AppError> {
    return Result.succeed({ cents: 1 });
  }
}

const execute =
  (resolver: new () => object, runtime: Awaited<ReturnType<typeof generate>>) => (query: string) =>
    executeGraphqlRequest({
      runtime,
      resolvers: [resolver],
      resolveResolver: (r) => new r(),
      request: { query },
    });

const generate = (resolver: new () => object) =>
  generateGraphqlRuntimeForResolvers([resolver], options);

describe('object union return types', () => {
  it('publishes byethrow results as GraphQL unions named by their type arguments', async () => {
    const runtime = await generate(ResultResolver);

    expect(runtime.schemaSdl).toContain(`type Query {
  user: UserAppErrorResult!
  post: PostAppErrorResult!
  me: UserPayload
}`);
    expect(runtime.schemaSdl).toContain('union UserAppErrorResult = UserSuccess | AppErrorFailure');
    expect(runtime.schemaSdl).toContain('union PostAppErrorResult = PostSuccess | AppErrorFailure');
    expect(runtime.schemaSdl).toContain('union UserPayload = UserSuccess | AppErrorFailure');
    expect(runtime.schemaSdl).toContain(`type UserSuccess {
  type: String!
  value: UserSuccessValue!
}`);
    expect(runtime.schemaSdl).toContain(`type PostSuccessValue {
  title: String!
}`);
  });

  it('returns byethrow results as the member their type field names', async () => {
    const runtime = await generate(ResultResolver);

    const result = await execute(
      ResultResolver,
      runtime,
    )(`{
      user { __typename ... on UserSuccess { value { id } } }
      post { __typename ... on AppErrorFailure { error { code } } }
      me { __typename ... on UserSuccess { value { id } } }
    }`);

    expect(result).toEqual({
      data: {
        user: { __typename: 'UserSuccess', value: { id: 'u1' } },
        post: { __typename: 'AppErrorFailure', error: { code: 'NOT_FOUND' } },
        me: { __typename: 'UserSuccess', value: { id: 'me' } },
      },
    });
  });

  it('keeps GqlOutput scalars inside a result, also when declared in another module', async () => {
    const runtime = await generate(ScalarResultResolver);

    expect(runtime.schemaSdl).toContain(`type PriceSuccessValue {
  amount: ResultMoney!
}`);
    expect(runtime.schemaSdl).toContain(`type MoneyValueSuccess {
  type: String!
  value: ResultMoney!
}`);
    expect(runtime.schemaSdl).toContain('nullable: ResultMoney\n');
    expect(runtime.schemaSdl).toContain(
      'type MoneyValueMoneyValueDefaultBox {\n  value: ResultMoney!\n}',
    );
    const result = await execute(
      ScalarResultResolver,
      runtime,
    )(`{
      price { ... on PriceSuccess { value { amount } } }
      total { ... on MoneyValueSuccess { value } }
      defaultBox { value }
      nullable
      maybeTotal { ... on MoneyValueSuccess { value } }
    }`);
    expect(result).toEqual({
      data: {
        price: { value: { amount: 1299 } },
        total: { value: 500 },
        defaultBox: { value: 700 },
        nullable: 800,
        maybeTotal: { value: 900 },
      },
    });
  });

  it('asks for a name instead of inventing one for an anonymous type argument', async () => {
    await expect(generate(AnonymousArgumentResolver)).rejects.toThrow(
      'GraphQL cannot name the anonymous type argument',
    );
  });

  it('publishes a union returned through a Promise', async () => {
    const runtime = await generate(PetResolver);

    expect(runtime.schemaSdl).toContain('pet: Pet!');
    expect(runtime.schemaSdl).toContain('union Pet = Cat | Dog');
  });

  it('keeps each member field type and resolves members by their discriminator', async () => {
    const runtime = await generate(FieldResolver);

    expect(runtime.schemaSdl).toMatch(/type TextField \{[^}]*value: String!/);
    expect(runtime.schemaSdl).toMatch(/type NumberField \{[^}]*value: Float!/);
    const result = await execute(
      FieldResolver,
      runtime,
    )('{ field { __typename ... on NumberField { number: value } } }');
    expect(result).toEqual({ data: { field: { __typename: 'NumberField', number: 1 } } });
  });

  it('resolves members without a discriminator by their required fields only', async () => {
    const runtime = await generate(AttachmentResolver);

    const result = await execute(AttachmentResolver, runtime)('{ attachment { __typename } }');
    expect(result).toEqual({ data: { attachment: { __typename: 'Link' } } });
  });

  it('rejects a union whose member values could match another member', async () => {
    await expect(generate(OverlappingResolver)).rejects.toThrow(
      'GraphQL union DraftPublished cannot tell Draft from Published at runtime',
    );
  });

  it('rejects generic instantiations whose generated names collide', async () => {
    await expect(generate(CollidingNameResolver)).rejects.toThrow(
      'Duplicate GraphQL union with incompatible members: ABCResult',
    );
  });
});
