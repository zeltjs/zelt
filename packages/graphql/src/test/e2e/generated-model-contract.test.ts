import { createApp, http, Injectable, inject } from '@zeltjs/core';
import * as v from 'valibot';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GeneratedGraphqlRuntime, ID } from '../../index';
import {
  computeGraphqlPrebuiltHash,
  graphql,
  Query,
  Relation,
  ResolveMultiField,
  Resolver,
} from '../../index';
import type {
  GeneratedPost,
  GeneratedUser,
  Label,
  PostId,
  Score,
  UserId,
} from '../fixtures/generated-model.types';
import { tsconfig } from '../fixtures/tsconfig';

const userId = 'u1' as UserId;
const postId = v.parse(v.pipe(v.string(), v.brand('PostId')), 'p1');
const score = v.parse(v.pipe(v.number(), v.brand('Score')), 1);
const label = 'Ada' as Label;

declare module '../fixtures/generated-model.types' {
  interface GeneratedUser {
    readonly displayName: string;
    readonly initials: string;
    readonly hasPassword: boolean;
    readonly brandedNames: readonly (Label | null)[] | null;
  }
  interface GeneratedPost {
    readonly createdAt: string;
    readonly brandedScore: Score | null;
    readonly scoresById: readonly Score[];
  }
}
type Call = { readonly method: string; readonly ids: readonly string[] };
const calls: Call[] = [];

@Injectable()
class Database {
  readonly firstName = label;
  readonly createdAt = new Date('2026-01-02T00:00:00.000Z');
}
@Injectable()
class Suffix {
  readonly value = '!';
}

abstract class GeneratedUserResolver {
  protected readonly db = inject(Database);

  @ResolveMultiField()
  columns(
    refs: readonly Pick<GeneratedUser, 'id'>[],
  ): ReadonlyMap<
    GeneratedUser['id'],
    Pick<GeneratedUser, 'firstName' | 'aliases' | '$passwordHash'>
  > {
    calls.push({ method: 'users', ids: refs.map(({ id }) => id) });
    return new Map(
      refs.map(({ id }) => [
        id,
        {
          firstName: this.db.firstName,
          aliases: [this.db.firstName, null],
          $passwordHash: 'hash',
        },
      ]),
    );
  }

  @Relation()
  posts(
    refs: readonly Pick<GeneratedUser, 'id'>[],
  ): ReadonlyMap<GeneratedUser['id'], readonly Pick<GeneratedPost, 'id'>[]> {
    calls.push({ method: 'postsRelation', ids: refs.map(({ id }) => id) });
    return new Map(refs.map(({ id }) => [id, [{ id: postId }]]));
  }

  @ResolveMultiField()
  hasPassword(user: Pick<GeneratedUser, '$passwordHash'>): Pick<GeneratedUser, 'hasPassword'> {
    return { hasPassword: user.$passwordHash.length > 0 };
  }
}

@Resolver()
class UserResolver extends GeneratedUserResolver {
  constructor(private readonly suffix = inject(Suffix)) {
    super();
  }

  @Query()
  users(): readonly Pick<GeneratedUser, 'id'>[] {
    return [{ id: userId }, { id: userId }];
  }

  @ResolveMultiField()
  displayName(user: Pick<GeneratedUser, 'firstName'>): Pick<GeneratedUser, 'displayName'> {
    return { displayName: `${user.firstName}${this.suffix.value}` };
  }

  @ResolveMultiField()
  initials(user: Pick<GeneratedUser, 'displayName'>): Pick<GeneratedUser, 'initials'> {
    return { initials: user.displayName.slice(0, 1) };
  }

  @ResolveMultiField()
  brandedNames(user: Pick<GeneratedUser, 'firstName'>): Pick<GeneratedUser, 'brandedNames'> {
    return { brandedNames: [user.firstName, null] };
  }
}

abstract class GeneratedPostResolver {
  protected readonly db = inject(Database);

  @ResolveMultiField()
  columns(
    refs: readonly Pick<GeneratedPost, 'id'>[],
  ): ReadonlyMap<
    GeneratedPost['id'],
    Pick<GeneratedPost, 'score' | 'scores' | '$createdAt' | '$authorId'>
  > {
    calls.push({ method: 'posts', ids: refs.map(({ id }) => id) });
    return new Map(
      refs.map(({ id }) => [
        id,
        {
          score,
          scores: [score],
          $createdAt: this.db.createdAt,
          $authorId: userId,
        },
      ]),
    );
  }

  @Relation()
  author(post: Pick<GeneratedPost, '$authorId'>): Pick<GeneratedUser, 'id'> {
    return { id: post.$authorId };
  }
}

@Resolver()
class PostResolver extends GeneratedPostResolver {
  @Query()
  posts(): readonly Pick<GeneratedPost, 'id'>[] {
    return [{ id: postId }, { id: postId }];
  }

  @ResolveMultiField()
  createdAt(post: Pick<GeneratedPost, '$createdAt'>): Pick<GeneratedPost, 'createdAt'> {
    return { createdAt: post.$createdAt.toISOString() };
  }

  @ResolveMultiField()
  brandedScore(post: Pick<GeneratedPost, 'score'>): Pick<GeneratedPost, 'brandedScore'> {
    return { brandedScore: post.score };
  }

  @ResolveMultiField()
  scoresById(
    posts: readonly Pick<GeneratedPost, 'id'>[],
  ): ReadonlyMap<GeneratedPost['id'], Pick<GeneratedPost, 'scoresById'>> {
    calls.push({ method: 'scoresById', ids: posts.map(({ id }) => id) });
    return new Map(posts.map(({ id }) => [id, { scoresById: [score] }]));
  }
}

@Resolver()
class DuplicateColumnResolver extends GeneratedUserResolver {
  @ResolveMultiField()
  firstName(_user: Pick<GeneratedUser, 'id'>): Pick<GeneratedUser, 'firstName'> {
    return { firstName: label };
  }
}

@Resolver()
class WrongMapKeyResolver {
  @ResolveMultiField()
  broken(
    _posts: readonly Pick<WrongMapKey, 'id'>[],
  ): ReadonlyMap<number, Pick<WrongMapKey, 'broken'>> {
    return new Map();
  }
}

@Resolver()
class UnsupportedComputedResolver {
  @ResolveMultiField()
  date(_post: Pick<OpaqueModel, 'id'>): Pick<OpaqueModel, 'date'> {
    return { date: new Date(0) };
  }
}

@Resolver()
class LiteralComputedResolver {
  @ResolveMultiField()
  state(_post: Pick<OpaqueModel, 'id'>): Pick<OpaqueModel, 'state'> {
    return { state: 'on' };
  }
}

@Resolver()
class BigintComputedResolver {
  @ResolveMultiField()
  big(_post: Pick<OpaqueModel, 'id'>): Pick<OpaqueModel, 'big'> {
    return { big: 1n };
  }
}

type WrongMapKey = { readonly id: ID<PostId>; readonly broken: string };
type OpaqueModel = {
  readonly id: ID;
  readonly date: Date;
  readonly state: 'on' | 'off';
  readonly big: bigint;
};

@Resolver()
class MissingAugmentedResolver extends GeneratedUserResolver {}

const resolvers = [UserResolver, PostResolver];
let runtime: GeneratedGraphqlRuntime;
let resolversHash: string;
beforeAll(async () => {
  runtime = await generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
  resolversHash = await computeGraphqlPrebuiltHash('/graphql', resolvers);
}, 30_000);
beforeEach(() => {
  calls.length = 0;
});

it.each([
  [DuplicateColumnResolver, 'duplicate field GeneratedUser.firstName'],
  [WrongMapKeyResolver, 'Map key must match model id type'],
  [UnsupportedComputedResolver, 'unsupported public property OpaqueModel.date'],
  [LiteralComputedResolver, 'unsupported public property OpaqueModel.state'],
  [BigintComputedResolver, 'unsupported public property OpaqueModel.big'],
  [MissingAugmentedResolver, 'GeneratedUser.displayName has no resolver'],
])('rejects invalid generated-model extensions: %s', async (resolver, message) => {
  await expect(generateGraphqlRuntimeForResolvers([resolver], { tsconfig })).rejects.toThrow(
    message,
  );
});

it('preserves generic ID assignability and rejects incompatible brands', () => {
  expectTypeOf<UserId>().toExtend<ID<UserId>>();
  expectTypeOf<ID<UserId>>().toExtend<UserId>();
  expectTypeOf<string>().not.toExtend<ID<UserId>>();
  expectTypeOf<UserId>().not.toExtend<ID<PostId>>();
  expectTypeOf<PostId>().toExtend<ID<PostId>>();
  expectTypeOf<ID<PostId>>().toExtend<PostId>();
  expectTypeOf<string>().toExtend<ID>();
  expectTypeOf<number>().not.toExtend<ID>();
  // @ts-expect-error GraphQL IDs are restricted to strings, including branded strings.
  type NumericId = ID<number>;
  expectTypeOf<NumericId>().not.toExtend<ID>();
});

it('renders merged model fields and primitive brands with the existing supplier contract', () => {
  expect(runtime.schemaSdl).toContain('type GeneratedUser {\n  id: ID!');
  expect(runtime.schemaSdl).toContain('type GeneratedPost {\n  id: ID!');
  expect(runtime.schemaSdl).toContain('firstName: String!');
  expect(runtime.schemaSdl).toContain('aliases: [String]');
  expect(runtime.schemaSdl).toContain('score: Float');
  expect(runtime.schemaSdl).toContain('scores: [Float!]!');
  expect(runtime.schemaSdl).toContain('brandedNames: [String]');
  expect(runtime.schemaSdl).toContain('brandedScore: Float');
  expect(runtime.schemaSdl).toContain('createdAt: String!');
  expect(runtime.schemaSdl).toContain('initials: String!');
  expect(runtime.schemaSdl).not.toContain('$');
  expect(runtime.models?.['GeneratedPost']?.properties.map(({ name }) => name)).toContain(
    'createdAt',
  );
});

describe.each(['sync', 'async'] as const)('generated resolver endpoint (%s)', (contextMode) => {
  it('injects both constructors and base fields, batches string ids and reuses relation data', async () => {
    const running = await createApp(
      [http({ children: [graphql({ path: '/graphql', resolvers })] })],
      { contextMode },
    ).createRuntime({
      prebuilt: { version: 1, features: { graphql: { graphql: { runtime, resolversHash } } } },
    });
    try {
      for (let operation = 0; operation < 2; operation++) {
        calls.length = 0;
        const response = await running.http.request('/graphql', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: `{
            users { id displayName initials hasPassword brandedNames posts {
              id score scores brandedScore scoresById createdAt author { displayName initials }
            } }
            posts { id createdAt scoresById }
          }`,
          }),
        });
        const post = {
          id: 'p1',
          score: 1,
          scores: [1],
          brandedScore: 1,
          scoresById: [1],
          createdAt: '2026-01-02T00:00:00.000Z',
          author: { displayName: 'Ada!', initials: 'A' },
        };
        const user = {
          id: 'u1',
          displayName: 'Ada!',
          initials: 'A',
          hasPassword: true,
          brandedNames: ['Ada', null],
          posts: [post],
        };
        expect(await response.json()).toEqual({
          data: {
            users: [user, user],
            posts: [1, 2].map(() => ({ id: 'p1', createdAt: post.createdAt, scoresById: [1] })),
          },
        });
        expect(calls.filter(({ method }) => method === 'users')).toEqual([
          { method: 'users', ids: ['u1'] },
        ]);
        expect(calls.filter(({ method }) => method === 'posts')).toEqual([
          { method: 'posts', ids: ['p1'] },
        ]);
        expect(calls.filter(({ method }) => method === 'scoresById')).toEqual([
          { method: 'scoresById', ids: ['p1'] },
        ]);
      }
    } finally {
      await running.shutdown();
    }
  });
});
