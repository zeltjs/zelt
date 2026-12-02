import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { executeGraphqlRequest } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import { Query, Resolver } from './index';

const options = { tsconfig: resolve(__dirname, '../tsconfig.json') };

type Cat = { readonly meow: string };
type Dog = { readonly bark: number };
type Pet = Cat | Dog;

// Same shape as a Result library that represents outcomes as plain objects.
type Success<T> = { type: 'Success'; readonly value: T };
type Failure<E> = { type: 'Failure'; readonly error: E };
type Result<T, E> = Success<T> | Failure<E>;
// eslint-disable-next-line @9wick/strict-type-rules/no-promise-result -- reproduces the library's own ResultAsync alias
type ResultAsync<T, E> = Promise<Result<T, E>>;

type User = { readonly id: string };
type Post = { readonly title: string };
type AppError = { readonly code: string };
type UserPayload = Result<User, AppError>;

type TextField = { kind: 'text'; readonly value: string };
type NumberField = { kind: 'number'; readonly value: number };
type Field = TextField | NumberField;

// Both members carry the same keys and no literal that tells them apart.
type TextLater = { readonly later: Promise<string> };
type NumberLater = { readonly later: Promise<number> };
type Later = NumberLater | TextLater;

@Resolver()
class AsyncPetResolver {
  @Query()
  pet(): Promise<Pet> {
    return Promise.resolve({ meow: 'nyan' });
  }
}

@Resolver()
class ResultResolver {
  @Query()
  user(): ResultAsync<User, AppError> {
    return Promise.resolve({ type: 'Success', value: { id: 'u1' } });
  }

  @Query()
  post(): Result<Post, AppError> {
    return { type: 'Failure', error: { code: 'NOT_FOUND' } };
  }
}

@Resolver()
class AliasedResultResolver {
  @Query()
  me(): UserPayload {
    return { type: 'Success', value: { id: 'me' } };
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
class LaterResolver {
  @Query()
  later(): Later {
    return { later: Promise.resolve('soon') };
  }
}

describe('object union return types', () => {
  it('emits a named union when the union is returned through a Promise', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([AsyncPetResolver], options);

    expect(runtime.schemaSdl).toContain('pet: Pet!');
    expect(runtime.schemaSdl).toContain('union Pet = Cat | Dog');
  });

  it('gives each instantiation of a generic object type its own GraphQL type', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([ResultResolver], options);

    expect(runtime.schemaSdl).toContain(`type Query {
  user: UserAppErrorResult!
  post: PostAppErrorResult!
}`);
    expect(runtime.schemaSdl).toContain('union UserAppErrorResult = UserSuccess | AppErrorFailure');
    expect(runtime.schemaSdl).toContain('union PostAppErrorResult = PostSuccess | AppErrorFailure');
    expect(runtime.schemaSdl).toContain(`type UserSuccessValue {
  id: String!
}`);
    expect(runtime.schemaSdl).toContain(`type PostSuccessValue {
  title: String!
}`);
  });

  it('names a union by the alias that wraps a generic union', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([AliasedResultResolver], options);

    expect(runtime.schemaSdl).toContain('me: UserPayload!');
    expect(runtime.schemaSdl).toContain('union UserPayload = UserSuccess | AppErrorFailure');
  });

  it('keeps each member field type when members share field names', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([FieldResolver], options);

    expect(runtime.schemaSdl).toContain('union Field = TextField | NumberField');
    expect(runtime.schemaSdl).toMatch(/type TextField \{[^}]*value: String!/);
    expect(runtime.schemaSdl).toMatch(/type NumberField \{[^}]*value: Float!/);
  });

  it('rejects members the runtime cannot tell apart', async () => {
    await expect(generateGraphqlRuntimeForResolvers([LaterResolver], options)).rejects.toThrow(
      'GraphQL union Later cannot tell NumberLater and TextLater apart at runtime',
    );
  });

  it('resolves members that share keys by their literal fields', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([FieldResolver], options);

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [FieldResolver],
      resolveResolver: (resolver) => new resolver(),
      request: {
        query: '{ field { __typename ... on NumberField { number: value } } }',
      },
    });

    expect(result).toEqual({ data: { field: { __typename: 'NumberField', number: 1 } } });
  });

  it('returns plain union objects as the matching member', async () => {
    const runtime = await generateGraphqlRuntimeForResolvers([ResultResolver], options);

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [ResultResolver],
      resolveResolver: (resolver) => new resolver(),
      request: {
        query: `{
          user { __typename ... on UserSuccess { value { id } } ... on AppErrorFailure { error { code } } }
          post { __typename ... on PostSuccess { value { title } } ... on AppErrorFailure { error { code } } }
        }`,
      },
    });

    expect(result).toEqual({
      data: {
        user: { __typename: 'UserSuccess', value: { id: 'u1' } },
        post: { __typename: 'AppErrorFailure', error: { code: 'NOT_FOUND' } },
      },
    });
  });
});
