import { resolve } from 'node:path';
import { Result } from '@praha/byethrow';
import { buildSchema } from 'graphql';
import { beforeEach, describe, expect, it } from 'vitest';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput, ID } from './index';
import {
  gqlScalar,
  Mutation,
  Query,
  Relation,
  ResolveField,
  ResolveMultiField,
  Resolver,
} from './index';

const tsconfig = resolve(__dirname, '../tsconfig.json');

type TimestampValue = { readonly iso: string };

export const TimestampScalar = gqlScalar('Timestamp', {
  serialize: (value: TimestampValue) => value.iso,
});

type Address = {
  readonly city: string;
  readonly zip: string;
};

type NotFound = {
  kind: 'NOT_FOUND';
  readonly entityId: string;
};

type Forbidden = {
  kind: 'FORBIDDEN';
  readonly reason: string;
};

type Page<T> = {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
};

type Post = {
  readonly id: ID;
  readonly title: string;
  readonly publishedAt: GqlOutput<typeof TimestampScalar>;
};

type User = {
  readonly id: ID;
  readonly name: string;
  readonly role: 'admin' | 'member';
  readonly status: 'active' | 'suspended';
  readonly address: Address;
  readonly joinedAt: GqlOutput<typeof TimestampScalar>;
  readonly $suspended: boolean;
  readonly $featuredPostId: ID | null;
  readonly posts: readonly Post[];
  readonly featuredPost: Result.Result<Pick<Post, 'id'>, NotFound>;
};

type Call = { readonly method: string; readonly ids: readonly string[] };
const calls: Call[] = [];

abstract class GeneratedUserResolverBase {
  @ResolveMultiField()
  loadUsers(
    refs: readonly Pick<User, 'id'>[],
  ): ReadonlyMap<
    User['id'],
    Pick<User, 'name' | 'role' | 'address' | 'joinedAt' | '$suspended' | '$featuredPostId'>
  > {
    calls.push({ method: 'loadUsers', ids: refs.map(({ id }) => id) });
    return new Map(
      refs.map(({ id }) => [
        id,
        {
          name: `User ${id}`,
          role: id === 'u1' ? 'admin' : 'member',
          address: { city: id === 'u1' ? 'Tokyo' : 'Osaka', zip: '100-0001' },
          joinedAt: { iso: `2026-01-0${id === 'u1' ? '1' : '2'}T00:00:00.000Z` },
          $suspended: id === 'u2',
          $featuredPostId: id === 'u1' ? 'p1' : null,
        },
      ]),
    );
  }

  @Relation()
  posts(refs: readonly Pick<User, 'id'>[]): ReadonlyMap<User['id'], readonly Pick<Post, 'id'>[]> {
    calls.push({ method: 'userPosts', ids: refs.map(({ id }) => id) });
    return new Map(refs.map(({ id }) => [id, [{ id: `post-${id}` }]]));
  }
}

@Resolver()
class UserResolver extends GeneratedUserResolverBase {
  @Query()
  users(): {
    readonly items: readonly Pick<User, 'id'>[];
    readonly pageInfo: { readonly hasNextPage: boolean; readonly nextCursor: string | null };
  } {
    return {
      items: [{ id: 'u1' }, { id: 'u2' }, { id: 'u1' }],
      pageInfo: { hasNextPage: true, nextCursor: 'cursor-2' },
    };
  }

  @Query()
  pagedUsers(): Page<Pick<User, 'id'>> {
    return { items: [{ id: 'u1' }, { id: 'u2' }], nextCursor: null };
  }

  @Query()
  userResult(): Result.Result<Pick<User, 'id'>, NotFound> {
    return Result.succeed({ id: 'u1' });
  }

  @Query()
  missingUserResult(): Result.Result<Pick<User, 'id'>, NotFound> {
    return Result.fail({ kind: 'NOT_FOUND', entityId: 'u404' });
  }

  @Query()
  userOrNotFound(): Pick<User, 'id'> | NotFound {
    return { id: 'u1' };
  }

  @Query()
  userMatrix(): readonly (readonly Pick<User, 'id'>[])[] {
    return [[{ id: 'u1' }], [{ id: 'u2' }, { id: 'u1' }]];
  }

  @Mutation()
  promoteUser(): Result.ResultAsync<Pick<User, 'id'>, NotFound | Forbidden> {
    return Promise.resolve(Result.succeed({ id: 'u1' }));
  }

  @Mutation()
  denyPromotion(): Result.ResultAsync<Pick<User, 'id'>, NotFound | Forbidden> {
    return Promise.resolve(Result.fail({ kind: 'FORBIDDEN', reason: 'not_admin' }));
  }

  @ResolveField()
  status(user: Pick<User, '$suspended'>): User['status'] {
    return user.$suspended ? 'suspended' : 'active';
  }

  @ResolveField()
  featuredPost(user: Pick<User, '$featuredPostId'>): Result.Result<Pick<Post, 'id'>, NotFound> {
    if (!user.$featuredPostId) {
      return Result.fail({ kind: 'NOT_FOUND', entityId: 'none' });
    }
    return Result.succeed({ id: user.$featuredPostId });
  }
}

@Resolver()
class PostResolver {
  @ResolveMultiField()
  loadPosts(refs: readonly Pick<Post, 'id'>[]): ReadonlyMap<Post['id'], Pick<Post, 'title'>> {
    calls.push({ method: 'loadPosts', ids: refs.map(({ id }) => id) });
    return new Map(refs.map(({ id }) => [id, { title: `Title ${id}` }]));
  }

  @ResolveField()
  publishedAt(post: Pick<Post, 'id'>): GqlOutput<typeof TimestampScalar> {
    return { iso: `2026-02-01T00:00:00.000Z#${post.id}` };
  }
}

describe('unified model layer on top of the output type engine', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('composes Pick<Model, "id"> inside pagination, Result/ResultAsync, mutations, unions, and nested lists with DataLoader batching', async () => {
    const warnings: string[] = [];
    const runtime = await generateGraphqlRuntimeForResolvers([UserResolver, PostResolver], {
      tsconfig,
      scalars: [TimestampScalar],
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings).toEqual([]);
    expect(() => buildSchema(runtime.schemaSdl)).not.toThrow();

    // Paginated inline object + generic Page<Pick<User, 'id'>>
    expect(runtime.schemaSdl).toContain('users: QueryUsers!');
    expect(runtime.schemaSdl).toContain(
      'type QueryUsers {\n  items: [User!]!\n  pageInfo: QueryUsersPageInfo!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'type QueryUsersPageInfo {\n  hasNextPage: Boolean!\n  nextCursor: String\n}',
    );
    expect(runtime.schemaSdl).toContain('pagedUsers: PageUser!');
    expect(runtime.schemaSdl).toContain(
      'type PageUser {\n  items: [User!]!\n  nextCursor: String\n}',
    );

    // Byethrow Result + ResultAsync with Pick<User, 'id'>
    expect(runtime.schemaSdl).toContain('union ResultUserNotFound = FailureNotFound | SuccessUser');
    expect(runtime.schemaSdl).toContain(
      'type SuccessUser {\n  type: SuccessUserType!\n  value: User!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'union MutationPromoteUser = MutationPromoteUserFailure | SuccessUser',
    );
    expect(runtime.schemaSdl).toContain('union QueryUserOrNotFound = NotFound | User');

    // Model fields: enums, custom scalars, value objects, and Result
    expect(runtime.schemaSdl).toContain('scalar Timestamp');
    expect(runtime.schemaSdl).toContain('role: UserRole!');
    expect(runtime.schemaSdl).toContain('status: UserStatus!');
    expect(runtime.schemaSdl).toContain('address: Address!');
    expect(runtime.schemaSdl).toContain('joinedAt: Timestamp!');
    expect(runtime.schemaSdl).toContain('featuredPost: ResultPostNotFound!');
    expect(runtime.schemaSdl).toContain('publishedAt: Timestamp!');

    // Manifest has no modelFields.Query (no top-level Pick<Model, 'id'> query) and survives pure JSON round-trip
    expect(runtime.modelFields?.['Query']).toBeUndefined();
    expect(runtime.scalarNames).toEqual(['Timestamp']);
    const serialized: unknown = JSON.parse(JSON.stringify({ runtime, resolversHash: 'h1' }));
    const parsed = parseGraphqlPrebuiltEntry(serialized);
    expect(parsed).toBeDefined();
    expect(parsed?.runtime.models).toEqual(runtime.models);
    expect(parsed?.runtime.modelFields).toEqual(runtime.modelFields);
    expect(parsed?.runtime.scalarNames).toEqual(['Timestamp']);

    // Execute paginated query + nested model fields + relations
    const pageResult = await executeGraphqlRequest({
      runtime,
      resolvers: [UserResolver, PostResolver],
      scalars: [TimestampScalar],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `{
          users {
            items {
              id
              name
              role
              status
              address { city zip }
              joinedAt
              posts { id title publishedAt }
              featuredPost {
                __typename
                ... on SuccessPost { successType: type value { id title } }
                ... on FailureNotFound { failureType: type error { kind entityId } }
              }
            }
            pageInfo { hasNextPage nextCursor }
          }
        }`,
      },
    });

    expect(pageResult).toEqual({
      data: {
        users: {
          items: [
            {
              id: 'u1',
              name: 'User u1',
              role: 'ADMIN',
              status: 'ACTIVE',
              address: { city: 'Tokyo', zip: '100-0001' },
              joinedAt: '2026-01-01T00:00:00.000Z',
              posts: [
                {
                  id: 'post-u1',
                  title: 'Title post-u1',
                  publishedAt: '2026-02-01T00:00:00.000Z#post-u1',
                },
              ],
              featuredPost: {
                __typename: 'SuccessPost',
                successType: 'SUCCESS',
                value: { id: 'p1', title: 'Title p1' },
              },
            },
            {
              id: 'u2',
              name: 'User u2',
              role: 'MEMBER',
              status: 'SUSPENDED',
              address: { city: 'Osaka', zip: '100-0001' },
              joinedAt: '2026-01-02T00:00:00.000Z',
              posts: [
                {
                  id: 'post-u2',
                  title: 'Title post-u2',
                  publishedAt: '2026-02-01T00:00:00.000Z#post-u2',
                },
              ],
              featuredPost: {
                __typename: 'FailureNotFound',
                failureType: 'FAILURE',
                error: { kind: 'NOT_FOUND', entityId: 'none' },
              },
            },
            {
              id: 'u1',
              name: 'User u1',
              role: 'ADMIN',
              status: 'ACTIVE',
              address: { city: 'Tokyo', zip: '100-0001' },
              joinedAt: '2026-01-01T00:00:00.000Z',
              posts: [
                {
                  id: 'post-u1',
                  title: 'Title post-u1',
                  publishedAt: '2026-02-01T00:00:00.000Z#post-u1',
                },
              ],
              featuredPost: {
                __typename: 'SuccessPost',
                successType: 'SUCCESS',
                value: { id: 'p1', title: 'Title p1' },
              },
            },
          ],
          pageInfo: { hasNextPage: true, nextCursor: 'cursor-2' },
        },
      },
    });
    // u1 and u2 were deduplicated and batched into a single provider & relation call
    expect(calls.filter((c) => c.method === 'loadUsers')).toEqual([
      { method: 'loadUsers', ids: ['u1', 'u2'] },
    ]);
    expect(calls.filter((c) => c.method === 'userPosts')).toEqual([
      { method: 'userPosts', ids: ['u1', 'u2'] },
    ]);

    // Execute Result, union, nested list, and Mutation
    calls.length = 0;
    const mixedResult = await executeGraphqlRequest({
      runtime,
      resolvers: [UserResolver, PostResolver],
      scalars: [TimestampScalar],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `{
          userResult {
            __typename
            ... on SuccessUser { type value { id name role posts { id title } } }
          }
          missingUserResult {
            __typename
            ... on FailureNotFound { type error { kind entityId } }
          }
          userOrNotFound {
            __typename
            ... on User { id name }
          }
          userMatrix { id name }
        }`,
      },
    });
    expect(mixedResult).toEqual({
      data: {
        userResult: {
          __typename: 'SuccessUser',
          type: 'SUCCESS',
          value: {
            id: 'u1',
            name: 'User u1',
            role: 'ADMIN',
            posts: [{ id: 'post-u1', title: 'Title post-u1' }],
          },
        },
        missingUserResult: {
          __typename: 'FailureNotFound',
          type: 'FAILURE',
          error: { kind: 'NOT_FOUND', entityId: 'u404' },
        },
        userOrNotFound: {
          __typename: 'User',
          id: 'u1',
          name: 'User u1',
        },
        userMatrix: [
          [{ id: 'u1', name: 'User u1' }],
          [
            { id: 'u2', name: 'User u2' },
            { id: 'u1', name: 'User u1' },
          ],
        ],
      },
    });
    expect(calls.filter((c) => c.method === 'loadUsers')).toEqual([
      { method: 'loadUsers', ids: ['u1', 'u2'] },
    ]);

    // Execute Mutations (Success hydrates User; Failure skips provider)
    calls.length = 0;
    const mutationResult = await executeGraphqlRequest({
      runtime,
      resolvers: [UserResolver, PostResolver],
      scalars: [TimestampScalar],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `mutation {
          promoteUser {
            __typename
            ... on SuccessUser { type value { id name status } }
          }
          denyPromotion {
            __typename
            ... on MutationDenyPromotionFailure {
              type
              error { ... on Forbidden { kind reason } }
            }
          }
        }`,
      },
    });
    expect(mutationResult).toEqual({
      data: {
        promoteUser: {
          __typename: 'SuccessUser',
          type: 'SUCCESS',
          value: { id: 'u1', name: 'User u1', status: 'ACTIVE' },
        },
        denyPromotion: {
          __typename: 'MutationDenyPromotionFailure',
          type: 'FAILURE',
          error: { kind: 'FORBIDDEN', reason: 'not_admin' },
        },
      },
    });
    expect(calls).toEqual([{ method: 'loadUsers', ids: ['u1'] }]);
  });

  it('preserves reference-getter safety and sparse-array error paths on composed Model outputs', async () => {
    type Item = { readonly id: ID; readonly label: string };

    const safeRef = Object.defineProperty(
      // oxlint-disable-next-line unicorn/no-thenable -- Regression fixture: extra getters must not be read.
      Object.defineProperty({ id: 'i1' }, 'then', {
        get() {
          throw new Error('Reference then must not be read');
        },
      }),
      'unrelated',
      {
        enumerable: true,
        get() {
          throw new Error('Unrelated getter must not be read');
        },
      },
    );

    const sparseList: (Pick<Item, 'id'> | null)[] = [];
    sparseList.length = 2;

    @Resolver()
    class SafetyResolver {
      @Mutation()
      createItem(): Pick<Item, 'id'> {
        return safeRef;
      }

      @Query()
      wrapped(): {
        readonly item: Pick<Item, 'id'>;
        readonly list: readonly (Pick<Item, 'id'> | null)[];
      } {
        return { item: safeRef, list: sparseList };
      }

      @ResolveMultiField()
      load(refs: readonly Pick<Item, 'id'>[]): ReadonlyMap<Item['id'], Pick<Item, 'label'>> {
        return new Map(refs.map(({ id }) => [id, { label: `Item ${id}` }]));
      }
    }

    const runtime = await generateGraphqlRuntimeForResolvers([SafetyResolver], { tsconfig });

    const mutRes = await executeGraphqlRequest({
      runtime,
      resolvers: [SafetyResolver],
      resolveResolver: (Cls) => new Cls(),
      request: { query: 'mutation { createItem { id label } }' },
    });
    expect(mutRes).toEqual({ data: { createItem: { id: 'i1', label: 'Item i1' } } });

    const queryRes = await executeGraphqlRequest({
      runtime,
      resolvers: [SafetyResolver],
      resolveResolver: (Cls) => new Cls(),
      request: { query: '{ wrapped { item { id label } list { id } } }' },
    });
    expect(queryRes.data).toEqual({
      wrapped: { item: { id: 'i1', label: 'Item i1' }, list: [null, null] },
    });
    expect(queryRes.errors?.map((e) => e.path)).toEqual([
      ['wrapped', 'list', 0],
      ['wrapped', 'list', 1],
    ]);
  });
});
