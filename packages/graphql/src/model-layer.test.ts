import { resolve } from 'node:path';
import { Result } from '@praha/byethrow';
import { toJsonSchema } from '@valibot/to-json-schema';
import { buildSchema } from 'graphql';
import { beforeEach, describe, expect, it } from 'vitest';
import { RenameUserInput } from './gql-args-sample.lib';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import { generateGraphqlRuntimeForResolvers } from './graphql-sdl-generator.lib';
import type { GqlOutput, ID } from './index';
import {
  args,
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

type UserFound = { kind: 'FOUND'; readonly user: Pick<User, 'id'> };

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
  userOrNotFound(): UserFound | NotFound {
    return { kind: 'FOUND', user: { id: 'u1' } };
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

    expect(runtime.schemaSdl).toContain('union ResultUserNotFound = FailureNotFound | SuccessUser');
    expect(runtime.schemaSdl).toContain(
      'type SuccessUser {\n  type: SuccessUserType!\n  value: User!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'union MutationPromoteUser = MutationPromoteUserFailure | SuccessUser',
    );
    expect(runtime.schemaSdl).toContain('union QueryUserOrNotFound = NotFound | UserFound');

    expect(runtime.schemaSdl).toContain('scalar Timestamp');
    expect(runtime.schemaSdl).toContain('role: UserRole!');
    expect(runtime.schemaSdl).toContain('status: UserStatus!');
    expect(runtime.schemaSdl).toContain('address: Address!');
    expect(runtime.schemaSdl).toContain('joinedAt: Timestamp!');
    expect(runtime.schemaSdl).toContain('featuredPost: ResultPostNotFound!');
    expect(runtime.schemaSdl).toContain('publishedAt: Timestamp!');

    expect(runtime.modelFields?.['Query']).toBeUndefined();
    expect(runtime.scalarNames).toEqual(['Timestamp']);
    const serialized: unknown = JSON.parse(JSON.stringify({ runtime, resolversHash: 'h1' }));
    const parsed = parseGraphqlPrebuiltEntry(serialized);
    expect(parsed).toBeDefined();
    expect(parsed?.runtime.models).toEqual(runtime.models);
    expect(parsed?.runtime.modelFields).toEqual(runtime.modelFields);
    expect(parsed?.runtime.scalarNames).toEqual(['Timestamp']);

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
    expect(calls.filter((c) => c.method === 'loadUsers')).toEqual([
      { method: 'loadUsers', ids: ['u1', 'u2'] },
    ]);
    expect(calls.filter((c) => c.method === 'userPosts')).toEqual([
      { method: 'userPosts', ids: ['u1', 'u2'] },
    ]);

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
            ... on UserFound { user { id name } }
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
          __typename: 'UserFound',
          user: { id: 'u1', name: 'User u1' },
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

const execute = async (
  resolvers: Parameters<typeof generateGraphqlRuntimeForResolvers>[0],
  query: string,
) => {
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  const response = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: (Cls) => new Cls(),
    request: { query },
  });
  return { sdl: runtime.schemaSdl, response };
};

type NamedUser = { readonly id: ID; readonly name: string };

@Resolver()
class RenameResolver {
  constructor(
    private readonly users = new Map<string, string>(),
    private readonly batches: string[][] = [],
  ) {}

  @Query()
  usersInStore(): readonly Pick<NamedUser, 'id'>[] {
    return [{ id: 'u1' }];
  }

  @Mutation()
  setName(input = args(RenameUserInput)): Pick<NamedUser, 'id'> {
    this.users.set(input.id, input.name);
    return { id: input.id };
  }

  @Mutation()
  setNameResult(input = args(RenameUserInput)): Result.Result<Pick<NamedUser, 'id'>, NotFound> {
    return Result.succeed(this.setName(input));
  }

  @Mutation()
  batch(): readonly Pick<NamedUser, 'id'>[] {
    return [{ id: 'u1' }, { id: 'u2' }, { id: 'u1' }];
  }

  @ResolveMultiField()
  load(refs: readonly Pick<NamedUser, 'id'>[]): ReadonlyMap<ID, Pick<NamedUser, 'name'>> {
    this.batches.push(refs.map(({ id }) => id));
    return new Map(refs.map(({ id }) => [id, { name: this.users.get(id) ?? id }]));
  }
}

const executeRename = async (query: string) => {
  const runtime = await generateGraphqlRuntimeForResolvers([RenameResolver], {
    tsconfig,
    schemaAdapter: { toJsonSchema: () => toJsonSchema(RenameUserInput) },
    schemaResolver: (path) => import(/* @vite-ignore */ path),
  });
  const batches: string[][] = [];
  const resolver = new RenameResolver(new Map(), batches);
  const response = await executeGraphqlRequest({
    runtime,
    resolvers: [RenameResolver],
    resolveResolver: () => resolver,
    request: { query },
  });
  return { response, batches };
};

it('loads fresh model properties for each aliased mutation field', async () => {
  const { response, batches } = await executeRename(`mutation {
    first: setName(id: "u1", name: "One") { id name }
    second: setName(id: "u1", name: "Two") { id name }
  }`);
  expect(response).toEqual({
    data: { first: { id: 'u1', name: 'One' }, second: { id: 'u1', name: 'Two' } },
  });
  expect(batches).toEqual([['u1'], ['u1']]);
});

it('loads fresh model properties through Result for each aliased mutation field', async () => {
  const { response, batches } = await executeRename(`mutation {
    first: setNameResult(id: "u1", name: "One") { ... on SuccessNamedUser { value { id name } } }
    second: setNameResult(id: "u1", name: "Two") { ... on SuccessNamedUser { value { id name } } }
  }`);
  expect(response).toEqual({
    data: {
      first: { value: { id: 'u1', name: 'One' } },
      second: { value: { id: 'u1', name: 'Two' } },
    },
  });
  expect(batches).toEqual([['u1'], ['u1']]);
});

it('batches distinct IDs and deduplicates repeated IDs within a mutation field', async () => {
  const { response, batches } = await executeRename('mutation { batch { id name } }');
  expect(response).toEqual({
    data: {
      batch: [
        { id: 'u1', name: 'u1' },
        { id: 'u2', name: 'u2' },
        { id: 'u1', name: 'u1' },
      ],
    },
  });
  expect(batches).toEqual([['u1', 'u2']]);
});

type Entity = { readonly id: ID };
interface AliasUser extends Entity {
  readonly name: string;
}
type UserRef = Pick<AliasUser, 'id'>;
type RefOf<T extends Entity> = Pick<T, 'id'>;
type ChainedRef<T extends Entity> = RefOf<T>;

@Resolver()
class AliasUserFields {
  @ResolveField()
  name(user: Pick<AliasUser, 'id'>): string {
    return user.id;
  }
}

@Resolver()
class UserRefResolver {
  @Query()
  user(): UserRef {
    return { id: 'Ada' };
  }

  @Query()
  page(): Page<UserRef> {
    return { items: [this.user()], nextCursor: null };
  }

  @Mutation()
  save(): UserRef {
    return this.user();
  }

  @Mutation()
  result(): Result.Result<UserRef, NotFound> {
    return Result.succeed(this.user());
  }
}

@Resolver()
class GenericUserRefResolver {
  @Query()
  user(): RefOf<AliasUser> {
    return { id: 'Ada' };
  }

  @Query()
  page(): Page<ChainedRef<AliasUser>> {
    return { items: [this.user()], nextCursor: null };
  }

  @Mutation()
  save(): ChainedRef<AliasUser> {
    return this.user();
  }

  @Mutation()
  result(): Result.Result<RefOf<AliasUser>, NotFound> {
    return Result.succeed(this.user());
  }
}

it.each([UserRefResolver, GenericUserRefResolver])(
  'preserves the selected model across inherited ids in %p',
  async (resolver) => {
    const resolvers = [resolver, AliasUserFields];
    const { sdl, response } = await execute(resolvers, '{ user { name } page { items { name } } }');
    const schema = buildSchema(sdl);
    expect(schema.getQueryType()?.getFields()['user']?.type.toString()).toBe('AliasUser!');
    expect(schema.getMutationType()?.getFields()['save']?.type.toString()).toBe('AliasUser!');
    expect(response).toEqual({
      data: { user: { name: 'Ada' }, page: { items: [{ name: 'Ada' }] } },
    });
    expect(
      (
        await execute(
          resolvers,
          `mutation {
      save { name }
      result { ... on SuccessAliasUser { value { name } } }
    }`,
        )
      ).response,
    ).toEqual({
      data: { save: { name: 'Ada' }, result: { value: { name: 'Ada' } } },
    });
  },
);

it('maps an undefined root Query reference to null like a Mutation reference', async () => {
  @Resolver()
  class NullableRootResolver {
    @Query()
    user(): Pick<AliasUser, 'id'> | undefined {
      return undefined;
    }

    @Mutation()
    save(): Pick<AliasUser, 'id'> | undefined {
      return undefined;
    }
  }
  const resolvers = [NullableRootResolver, AliasUserFields];
  const { sdl, response } = await execute(resolvers, '{ user { name } }');
  expect(sdl).toContain('user: AliasUser\n');
  expect(response).toEqual({ data: { user: null } });
  expect((await execute(resolvers, 'mutation { save { name } }')).response).toEqual({
    data: { save: null },
  });
});

it('maps explicit undefined list entries to null in nullable Model lists', async () => {
  @Resolver()
  class NullableListResolver {
    @Query()
    matrix(): readonly (readonly (Pick<AliasUser, 'id'> | undefined)[])[] {
      return [[undefined], [{ id: 'Ada' }]];
    }

    @Query()
    mixed(): readonly (Pick<AliasUser, 'id'> | null | undefined)[] {
      return [null, undefined, { id: 'Ada' }];
    }
  }
  const { sdl, response } = await execute(
    [NullableListResolver, AliasUserFields],
    '{ matrix { name } mixed { name } }',
  );
  expect(sdl).toContain('matrix: [[AliasUser]!]!');
  expect(sdl).toContain('mixed: [AliasUser]!');
  expect(response).toEqual({
    data: { matrix: [[null], [{ name: 'Ada' }]], mixed: [null, null, { name: 'Ada' }] },
  });
});

@Resolver()
class RequiredQueryParameter {
  @Query()
  value(label: string): string {
    return label;
  }
}

@Resolver()
class RequiredMutationParameter {
  @Mutation()
  value(label: string): string {
    return label;
  }
}

it.each([RequiredQueryParameter, RequiredMutationParameter])(
  'rejects required root parameters without a default in %p',
  async (resolver) => {
    await expect(generateGraphqlRuntimeForResolvers([resolver], { tsconfig })).rejects.toThrow(
      /parameters require defaults/,
    );
  },
);

type RefFields = {
  readonly id: ID;
  readonly supplied: Pick<AliasUser, 'id'>;
  readonly computed: Pick<AliasUser, 'id'>;
};

it('hydrates supplied and computed Model references without reading extra getters', async () => {
  // oxlint-disable-next-line unicorn/no-thenable -- A model reference's extra getters must stay unread.
  const ref = Object.defineProperty({ id: 'Ada' }, 'then', {
    get() {
      throw new Error('Reference then must not be read');
    },
  });
  @Resolver()
  class RefFieldsResolver {
    @Query()
    refs(): Pick<RefFields, 'id'> {
      return { id: 'parent' };
    }

    @ResolveMultiField()
    supply(_parent: Pick<RefFields, 'id'>): Pick<RefFields, 'supplied'> {
      return { supplied: ref };
    }

    @ResolveField()
    computed(_parent: Pick<RefFields, 'id'>): Pick<AliasUser, 'id'> {
      return ref;
    }
  }
  const { response } = await execute(
    [RefFieldsResolver, AliasUserFields],
    '{ refs { supplied { name } computed { name } } }',
  );
  expect(response).toEqual({
    data: { refs: { supplied: { name: 'Ada' }, computed: { name: 'Ada' } } },
  });
});

it('publishes an intersection of a Model reference and fields as a value object', async () => {
  @Resolver()
  class IntersectionResolver {
    @Query()
    note(): Pick<Post, 'id'> & { readonly note: string } {
      return { id: 'p1', note: 'Pinned' };
    }
  }
  const { sdl, response } = await execute([IntersectionResolver], '{ note { id note } }');
  expect(sdl).toContain('type QueryNote {');
  expect(sdl).not.toContain('type Post {');
  expect(response).toEqual({ data: { note: { id: 'p1', note: 'Pinned' } } });
});

type Loop<T> = { readonly child: Loop<readonly T[]> };

@Resolver()
class ExpandingOutputResolver {
  @Query()
  loop(): Loop<string> {
    throw new Error('The resolver is never executed');
  }
}

@Resolver()
class ExpandingSupplyResolver {
  @ResolveMultiField()
  load(_ref: Pick<LoopModel, 'id'>): Pick<LoopModel, 'loop'> {
    throw new Error('The resolver is never executed');
  }
}

type LoopModel = { readonly id: ID; readonly loop: Loop<string> };

it.each([ExpandingOutputResolver, ExpandingSupplyResolver])(
  'reports unbounded generic expansion in %p',
  async (resolver) => {
    await expect(generateGraphqlRuntimeForResolvers([resolver], { tsconfig })).rejects.toThrow(
      /type expands without bound/i,
    );
  },
);

interface InheritedUser extends NamedUser {
  readonly caption: string;
  readonly related: AliasUser;
}

class BaseModelResolver<T extends NamedUser> {
  constructor(private readonly current: T) {}

  @Query()
  inheritedUser(): Pick<T, 'id'> {
    return this.current;
  }

  @Mutation()
  inheritedSave(): Pick<T, 'id'> {
    return this.current;
  }

  @ResolveMultiField()
  load(_parent: Pick<T, 'id'>): Pick<T, 'name'> {
    return this.current;
  }

  @ResolveField()
  caption(parent: Pick<T, 'name'>): string {
    return parent.name.toUpperCase();
  }

  @Relation()
  related(parent: Pick<T, 'id'>): Pick<AliasUser, 'id'> {
    return parent;
  }
}

@Resolver()
class ChildModelResolver extends BaseModelResolver<InheritedUser> {
  constructor() {
    super({ id: 'u1', name: 'Ada', caption: 'ADA', related: { id: 'u1', name: 'u1' } });
  }
}

it('generates and runs all five inherited Model resolver decorators', async () => {
  const resolvers = [ChildModelResolver, AliasUserFields];
  const { sdl, response } = await execute(
    resolvers,
    '{ inheritedUser { id name caption related { name } } }',
  );
  expect(sdl).toContain('inheritedUser: InheritedUser!');
  expect(sdl).toContain('inheritedSave: InheritedUser!');
  expect(sdl).toContain('related: AliasUser!');
  const user = { id: 'u1', name: 'Ada', caption: 'ADA', related: { name: 'u1' } };
  expect(response).toEqual({ data: { inheritedUser: user } });
  expect(
    (await execute(resolvers, 'mutation { inheritedSave { id name caption related { name } } }'))
      .response,
  ).toEqual({
    data: { inheritedSave: user },
  });
});

type ToRef<T> = T extends { readonly id: ID } ? Pick<T, 'id'> : never;
type IdOf<T extends Entity> = Pick<T, 'id'>;
type ElemRef<A extends readonly Entity[]> = IdOf<A[number]>;
type FieldRef<T extends Readonly<Record<K, Entity>>, K extends PropertyKey> = IdOf<T[K]>;
type EntityRef<T extends Entity> = IdOf<T & Entity>;

@Resolver()
class ConditionalRefResolver {
  @Query()
  conditional(): ToRef<AliasUser> {
    return { id: 'Ada' };
  }
}

@Resolver()
class IndexedRefResolver {
  @Query()
  element(): ElemRef<readonly AliasUser[]> {
    return { id: 'Ada' };
  }
}

@Resolver()
class KeyedRefResolver {
  @Query()
  owner(): FieldRef<{ readonly owner: AliasUser }, 'owner'> {
    return { id: 'Ada' };
  }
}

@Resolver()
class UnresolvedRefResolver {
  @Query()
  pending(): EntityRef<AliasUser> {
    return { id: 'Ada' };
  }
}

it.each([
  [ConditionalRefResolver, 'conditional'],
  [IndexedRefResolver, 'element'],
  [KeyedRefResolver, 'owner'],
] as const)('resolves the model behind a Pick alias in %p', async (resolver, field) => {
  const { sdl, response } = await execute([resolver, AliasUserFields], `{ ${field} { name } }`);
  expect(sdl).toContain(`${field}: AliasUser!`);
  expect(response).toEqual({ data: { [field]: { name: 'Ada' } } });
});

it('rejects a Pick alias whose model stays a type-parameter expression', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([UnresolvedRefResolver, AliasUserFields], { tsconfig }),
  ).rejects.toThrow(
    'UnresolvedRefResolver.pending: model must be a named object type; got T & Entity',
  );
});
