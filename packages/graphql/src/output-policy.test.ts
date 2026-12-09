import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Result } from '@praha/byethrow';
import { buildSchema, GraphQLUnionType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import {
  generateGraphqlRuntimeForResolvers,
  generateSdlForResolvers,
} from './graphql-sdl-generator.lib';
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

type Account = {
  readonly id: ID;
  readonly email: string;
  readonly passwordHash: string;
};

type NotFound = {
  kind: 'NOT_FOUND';
  readonly accountId: string;
};

type Forbidden = {
  kind: 'FORBIDDEN';
  readonly reason: string;
};

type Page<T> = {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
};

type Category = {
  readonly name: string;
  readonly children: readonly Category[];
};

@Resolver()
class ByethrowAccountResolver {
  @Query()
  account(): Result.Result<Omit<Account, 'passwordHash'>, NotFound> {
    return Result.succeed({ id: 'acc-1', email: 'ada@example.com' });
  }

  @Query()
  asyncAccount(): Result.ResultAsync<Account, NotFound> {
    return Promise.resolve(
      Result.succeed({ id: 'acc-2', email: 'grace@example.com', passwordHash: 'hidden' }),
    );
  }

  @Query()
  maybeAsync(): Result.ResultMaybeAsync<Account, NotFound> {
    return Result.fail({ kind: 'NOT_FOUND', accountId: 'missing' });
  }

  @Mutation()
  updateAccount(): Result.Result<Account, NotFound | Forbidden> {
    return Result.fail({ kind: 'FORBIDDEN', reason: 'insufficient_role' });
  }

  @Query()
  inferredResult() {
    return this.flag() ? Result.succeed({ label: 'ok' }) : Result.fail({ code: 'BAD_INPUT' });
  }

  @Query()
  nullableResult(): Result.Result<Account, NotFound> | null {
    return null;
  }

  @Query()
  extraRuntimeField(): Result.Result<Account, NotFound> {
    const raw = {
      ...Result.succeed({ id: 'acc-3', email: 'linus@example.com', passwordHash: 'x' }),
      error: { kind: 'NOT_FOUND' as const, accountId: 'debug' },
    };
    return raw;
  }

  private flag(): boolean {
    return true;
  }
}

@Resolver()
class AutoNamedAndRecursiveResolver {
  @Query()
  accountPreview(): Pick<Account, 'id' | 'email'> {
    return { id: 'acc-1', email: 'ada@example.com' };
  }

  @Query()
  accountPage(): Page<Account> {
    return {
      items: [{ id: 'acc-1', email: 'ada@example.com', passwordHash: 'h' }],
      nextCursor: null,
    };
  }

  @Query()
  categories(): Category {
    return { name: 'root', children: [{ name: 'child', children: [] }] };
  }

  @Mutation()
  pingConst():
    | { ok: 'true'; readonly latencyMs: number }
    | { ok: 'false'; readonly reason: string } {
    return { ok: 'true', latencyMs: 12 };
  }

  @Query()
  nestedEnumMatrix(): readonly (readonly ('draft' | 'published')[])[] {
    return [['draft', 'published']];
  }
}

type Cat = { kind: 'cat'; readonly id: string; readonly meow: string };
type Dog = { kind: 'dog'; readonly id: string; readonly bark: string };

@Resolver()
class UnionFieldExtensionResolver {
  @Query()
  pet(): Cat | Dog {
    return { kind: 'cat', id: 'c1', meow: 'nyan' };
  }

  @ResolveField()
  summary(cat: Cat): string {
    return `cat:${cat.id}:${cat.meow}`;
  }
}

@Resolver()
class WideningWarningResolver {
  @Mutation()
  pingBool(): { ok: true; readonly latencyMs: number } | { ok: false; readonly reason: string } {
    return { ok: false, reason: 'timeout' };
  }

  @Query()
  httpCode(): 200 | 404 {
    return 200;
  }

  @Query()
  pair(): readonly [string, string] {
    return ['left', 'right'];
  }

  @Query()
  prefixedId(): `user_${string}` {
    return 'user_123';
  }
}

describe('output type conversion policy (PR 1)', () => {
  it('converts Byethrow Result, ResultAsync, ResultMaybeAsync, inline error unions, and 1-value string literal enums', async () => {
    const warnings: string[] = [];
    const runtime = await generateGraphqlRuntimeForResolvers([ByethrowAccountResolver], {
      tsconfig,
      onWarning: (w) => warnings.push(w),
    });

    expect(warnings).toEqual([]);
    expect(() => buildSchema(runtime.schemaSdl)).not.toThrow();

    // Named args produce ResultAccountNotFound; unnamed args fall back to deterministic GraphQL path names
    expect(runtime.schemaSdl).toContain('asyncAccount: ResultAccountNotFound!');
    expect(runtime.schemaSdl).toContain('maybeAsync: ResultAccountNotFound!');
    expect(runtime.schemaSdl).toContain('nullableResult: ResultAccountNotFound');
    expect(runtime.schemaSdl).toContain(
      'union ResultAccountNotFound = FailureNotFound | SuccessAccount',
    );
    expect(runtime.schemaSdl).toContain(
      'union MutationUpdateAccount = MutationUpdateAccountFailure | SuccessAccount',
    );
    expect(runtime.schemaSdl).toContain(
      'union MutationUpdateAccountFailureError = Forbidden | NotFound',
    );
    // Single string literals become 1-value GraphQL enums so client types stay narrow
    expect(runtime.schemaSdl).toContain('enum SuccessAccountType {\n  SUCCESS\n}');
    expect(runtime.schemaSdl).toContain('enum FailureNotFoundType {\n  FAILURE\n}');
    expect(runtime.schemaSdl).toContain('id: ID!');

    const prebuilt = parseGraphqlPrebuiltEntry({ runtime, resolversHash: 'hash' });
    expect(prebuilt).toBeDefined();
    if (!prebuilt) throw new Error('Expected prebuilt entry');

    const response = await executeGraphqlRequest({
      runtime: prebuilt.runtime,
      resolvers: [ByethrowAccountResolver],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `
          mutation {
            updateAccount {
              __typename
              ... on MutationUpdateAccountFailure {
                type
                error {
                  __typename
                  ... on Forbidden { kind reason }
                }
              }
            }
          }
        `,
      },
    });
    expect(response).toEqual({
      data: {
        updateAccount: {
          __typename: 'MutationUpdateAccountFailure',
          type: 'FAILURE',
          error: {
            __typename: 'Forbidden',
            kind: 'FORBIDDEN',
            reason: 'insufficient_role',
          },
        },
      },
    });

    const queryRes = await executeGraphqlRequest({
      runtime,
      resolvers: [ByethrowAccountResolver],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `{
          account { ... on QueryAccountSuccess { type value { id email } } }
          maybeAsync { ... on FailureNotFound { type error { kind accountId } } }
          extraRuntimeField { ... on SuccessAccount { type value { id } } }
          nullableResult { __typename }
        }`,
      },
    });
    expect(queryRes).toEqual({
      data: {
        account: { type: 'SUCCESS', value: { id: 'acc-1', email: 'ada@example.com' } },
        maybeAsync: { type: 'FAILURE', error: { kind: 'NOT_FOUND', accountId: 'missing' } },
        extraRuntimeField: { type: 'SUCCESS', value: { id: 'acc-3' } },
        nullableResult: null,
      },
    });
  });

  it('auto-names Pick/Omit, inline unions, generic instantiations, recursive types, and nested enum lists', async () => {
    const warnings: string[] = [];
    const runtime = await generateGraphqlRuntimeForResolvers(
      [AutoNamedAndRecursiveResolver, UnionFieldExtensionResolver],
      { tsconfig, onWarning: (w) => warnings.push(w) },
    );

    expect(warnings).toEqual([]);
    expect(() => buildSchema(runtime.schemaSdl)).not.toThrow();
    expect(runtime.schemaSdl).toContain('accountPreview: QueryAccountPreview!');
    expect(runtime.schemaSdl).toContain('accountPage: PageAccount!');
    expect(runtime.schemaSdl).toContain(
      'type Category {\n  name: String!\n  children: [Category!]!\n}',
    );
    expect(runtime.schemaSdl).toContain(
      'union MutationPingConst = MutationPingConstOkFalse | MutationPingConstOkTrue',
    );
    expect(runtime.schemaSdl).toContain('union QueryPet = Cat | Dog');

    const res = await executeGraphqlRequest({
      runtime,
      resolvers: [AutoNamedAndRecursiveResolver, UnionFieldExtensionResolver],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `{
          categories { name children { name } }
          nestedEnumMatrix
          pet { ... on Cat { id meow summary } }
        }`,
      },
    });
    expect(res).toEqual({
      data: {
        categories: { name: 'root', children: [{ name: 'child' }] },
        nestedEnumMatrix: [['DRAFT', 'PUBLISHED']],
        pet: { id: 'c1', meow: 'nyan', summary: 'cat:c1:nyan' },
      },
    });
  });

  it('emits warnings and succeeds when TS types widen in GraphQL SDL (boolean literals, numeric literals, tuples, template literals)', async () => {
    const warnings: string[] = [];
    const runtime = await generateGraphqlRuntimeForResolvers([WideningWarningResolver], {
      tsconfig,
      onWarning: (w) => warnings.push(w),
    });

    expect(() => buildSchema(runtime.schemaSdl)).not.toThrow();
    expect(warnings.some((w) => w.includes('boolean literal') && w.includes('Boolean'))).toBe(true);
    expect(warnings.some((w) => w.includes('numeric literal') && w.includes('Float'))).toBe(true);
    expect(warnings.some((w) => w.includes('tuple') && w.includes('[String!]'))).toBe(true);
    expect(warnings.some((w) => w.includes('string subtype') && w.includes('String'))).toBe(true);

    const res = await executeGraphqlRequest({
      runtime,
      resolvers: [WideningWarningResolver],
      resolveResolver: (Cls) => new Cls(),
      request: {
        query: `mutation {
          pingBool {
            __typename
            ... on MutationPingBoolOkTrue { ok latencyMs }
            ... on MutationPingBoolOkFalse { ok reason }
          }
        }`,
      },
    });
    expect(res).toEqual({
      data: {
        pingBool: {
          __typename: 'MutationPingBoolOkFalse',
          ok: false,
          reason: 'timeout',
        },
      },
    });
  });

  it('rejects types that cannot be represented in GraphQL SDL', async () => {
    @Resolver()
    class VoidResultResolver {
      @Mutation()
      clear(): Result.Result<void, NotFound> {
        return Result.succeed();
      }
    }

    @Resolver()
    class EmptyObjectResolver {
      @Query()
      empty(): Record<string, never> {
        return {};
      }
    }

    @Resolver()
    class MixedUnionResolver {
      @Query()
      mixed(): Account | string {
        return 'raw';
      }
    }

    @Resolver()
    class MethodClassResolver {
      @Query()
      withMethod(): { readonly id: string; format(): string } {
        return { id: '1', format: () => '1' };
      }
    }

    @Resolver()
    class AmbiguousUnionResolver {
      @Query()
      ambiguous(): { readonly id: string } | { readonly id: string; readonly bio: string } {
        return { id: '1', bio: 'hi' };
      }
    }

    @Resolver()
    class HeterogeneousTupleResolver {
      @Query()
      tuple(): readonly [string, number] {
        return ['a', 1];
      }
    }

    const DuplicateNamePair = (() => {
      const first = (() => {
        type Twin = { readonly id: string };
        @Resolver()
        class FirstResolver {
          @Query()
          first(): Twin {
            return { id: '1' };
          }
        }
        return FirstResolver;
      })();
      const second = (() => {
        type Twin = { readonly count: number };
        @Resolver()
        class SecondResolver {
          @Query()
          second(): Twin {
            return { count: 2 };
          }
        }
        return SecondResolver;
      })();
      return [first, second] as const;
    })();

    @Resolver()
    class TemplateAmbiguousUnionResolver {
      @Query()
      ambiguous():
        | { tag: 'user_1'; readonly label: string }
        | { readonly tag: `user_${string}`; readonly label: string } {
        return { tag: 'user_1', label: 'a' };
      }
    }

    class WithPrivateField {
      readonly id = '1';
      private readonly secret = 'hidden';
      static read(instance: WithPrivateField): string {
        return instance.secret;
      }
    }

    class WithProtectedField {
      readonly id = '1';
      protected readonly secret = 'hidden';
      static read(instance: WithProtectedField): string {
        return instance.secret;
      }
    }

    class WithEsPrivateField {
      readonly id = '1';
      #token = 'hidden';
      static read(instance: WithEsPrivateField): string {
        return instance.#token;
      }
    }

    @Resolver()
    class PrivateFieldResolver {
      @Query()
      item(): WithPrivateField {
        return new WithPrivateField();
      }
    }

    @Resolver()
    class ProtectedFieldResolver {
      @Query()
      item(): WithProtectedField {
        return new WithProtectedField();
      }
    }

    @Resolver()
    class EsPrivateFieldResolver {
      @Query()
      item(): WithEsPrivateField {
        return new WithEsPrivateField();
      }
    }

    expect(WithPrivateField.read(new WithPrivateField())).toBe('hidden');
    expect(WithProtectedField.read(new WithProtectedField())).toBe('hidden');
    expect(WithEsPrivateField.read(new WithEsPrivateField())).toBe('hidden');

    await expect(generateSdlForResolvers([VoidResultResolver], { tsconfig })).rejects.toThrow(
      /void/i,
    );
    await expect(generateSdlForResolvers([EmptyObjectResolver], { tsconfig })).rejects.toThrow(
      /dictionary|index-signature|no GraphQL fields/i,
    );
    await expect(generateSdlForResolvers([MixedUnionResolver], { tsconfig })).rejects.toThrow(
      /union/i,
    );
    await expect(generateSdlForResolvers([MethodClassResolver], { tsconfig })).rejects.toThrow(
      /method|function/i,
    );
    await expect(generateSdlForResolvers([AmbiguousUnionResolver], { tsconfig })).rejects.toThrow(
      /cannot distinguish/i,
    );
    await expect(
      generateSdlForResolvers([TemplateAmbiguousUnionResolver], { tsconfig }),
    ).rejects.toThrow(/cannot distinguish/i);
    await expect(generateSdlForResolvers([PrivateFieldResolver], { tsconfig })).rejects.toThrow(
      /non-public property/i,
    );
    await expect(generateSdlForResolvers([ProtectedFieldResolver], { tsconfig })).rejects.toThrow(
      /non-public property/i,
    );
    await expect(generateSdlForResolvers([EsPrivateFieldResolver], { tsconfig })).rejects.toThrow(
      /non-public property/i,
    );
    await expect(
      generateSdlForResolvers([HeterogeneousTupleResolver], { tsconfig }),
    ).rejects.toThrow(/heterogeneous tuple.+Query.tuple/i);
    await expect(generateSdlForResolvers(DuplicateNamePair, { tsconfig })).rejects.toThrow(
      /type name conflict: Twin.*output-policy\.test\.ts:\d+.*output-policy\.test\.ts:\d+/i,
    );
  });
});

it('requires strictNullChecks, even when strict is enabled', async () => {
  const scratch = resolve(__dirname, '../../../.tmp');
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, 'graphql-strict-null-'));
  const config = join(dir, 'tsconfig.json');
  try {
    await writeFile(
      config,
      JSON.stringify({
        extends: tsconfig,
        compilerOptions: { strict: true, strictNullChecks: false },
      }),
    );
    await expect(
      generateSdlForResolvers([ByethrowAccountResolver], { tsconfig: config }),
    ).rejects.toThrow(/requires strictNullChecks: true.*erases null \| undefined/i);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

export const PolicyMoneyScalar = gqlScalar('PolicyMoney', {
  serialize: (value: { cents: number }) => value.cents,
});

class GenericDataResolver<T> {
  constructor(private readonly value: T) {}

  @Query()
  inherited(): Promise<T | null> {
    return Promise.resolve(this.value);
  }

  @Mutation()
  replace(): T {
    return this.value;
  }

  @ResolveField()
  mirror(parent: T): T {
    return parent;
  }

  @Query()
  inheritedMoney(): GqlOutput<typeof PolicyMoneyScalar> {
    return { cents: 123 };
  }
}

@Resolver()
class InheritedDataResolver extends GenericDataResolver<Account> {
  constructor() {
    super({ id: 'a1', email: 'ada@example.com', passwordHash: 'internal' });
  }
}

it('instantiates inherited query, mutation and field signatures and preserves concrete scalar annotations', async () => {
  const sdl = await generateSdlForResolvers([InheritedDataResolver], {
    tsconfig,
    scalars: [PolicyMoneyScalar],
  });
  expect(sdl).toContain('inherited: Account\n');
  expect(sdl).toContain('replace: Account!');
  expect(sdl).toContain('mirror: Account!');
  expect(sdl).toContain('inheritedMoney: PolicyMoney!');
});

type NodeModel = { readonly id: ID; readonly title: string; readonly related: NodeModel };
type NodeRef = Pick<NodeModel, 'id'>;

class GenericModelResolver<Parent, Ref, Values> {
  constructor(
    private readonly ref: Ref,
    private readonly values: Values,
  ) {}

  @Query()
  node(): Ref {
    return this.ref;
  }

  @ResolveMultiField()
  load(_parent: Parent): Values {
    return this.values;
  }

  @ResolveField()
  title(_parent: Parent): string {
    return 'A node';
  }

  @Relation()
  related(_parent: Parent): Ref {
    return this.ref;
  }
}

@Resolver()
class InheritedModelResolver extends GenericModelResolver<NodeRef, NodeRef, NodeRef> {
  constructor() {
    super({ id: '1' }, { id: '1' });
  }
}

it('instantiates model query, provider, field and relation signatures on the resolver class', async () => {
  const sdl = await generateSdlForResolvers([InheritedModelResolver], { tsconfig });
  expect(sdl).toContain('node: NodeModel!');
  expect(sdl).toContain('title: String!');
  expect(sdl).toContain('related: NodeModel!');
});

type Shape = { kind: 'circle'; r: number } | { kind: 'square'; side: number };
type Tree = { kind: 'leaf'; value: string } | { kind: 'branch'; child: Tree; children: Tree[] };
type NullableBox = { value: string } | null;
type NullableTree =
  | { kind: 'leaf'; value: string }
  | { kind: 'branch'; child: NullableTree }
  | null;

@Resolver()
class ReusedUnionResolver {
  @Query()
  shape(): Shape {
    return { kind: 'circle', r: 1 };
  }

  @Query()
  shapes(): Shape[] {
    return [];
  }
}

@Resolver()
class RecursiveUnionResolver {
  @Query()
  tree(): Tree {
    return { kind: 'leaf', value: 'leaf' };
  }
}

@Resolver()
class NullableBoxResolver {
  @Query()
  one(): NullableBox {
    return { value: 'a' };
  }

  @Query()
  two() {
    return this.one();
  }
}

@Resolver()
class NullableTreeResolver {
  @Query()
  one(): NullableTree {
    return { kind: 'branch', child: null };
  }

  @Query()
  two(): NullableTree {
    return null;
  }
}

it.each([
  [ReusedUnionResolver, ['union Shape = ShapeKindCircle | ShapeKindSquare', 'shapes: [Shape!]!']],
  [
    RecursiveUnionResolver,
    ['union Tree = TreeKindBranch | TreeKindLeaf', 'child: Tree!', 'children: [Tree!]!'],
  ],
  [NullableBoxResolver, ['type NullableBox {', 'one: NullableBox\n', 'two: NullableBox\n']],
  [
    NullableTreeResolver,
    [
      'union NullableTree = NullableTreeKindBranch | NullableTreeKindLeaf',
      'child: NullableTree\n',
      'two: NullableTree\n',
    ],
  ],
])('reuses and completes named output types for %p', async (resolver, snippets) => {
  const sdl = await generateSdlForResolvers([resolver], { tsconfig });
  expect(() => buildSchema(sdl)).not.toThrow();
  for (const snippet of snippets) expect(sdl).toContain(snippet);
});

type Maybe<T> = T | null;
type ArticleStatus = 'draft' | 'published';
type EditorialArticle = { readonly status: ArticleStatus };
type Staged = 'ready' | 'waiting' | null;

enum PolicyStatus {
  Open = 'open',
  Closed = 'closed',
}

enum SingleStatus {
  Only = 'only',
}

@Resolver()
class NullableWrapperResolver {
  @Query()
  account(): Maybe<Account> {
    return null;
  }

  @Query()
  status(): Maybe<ArticleStatus> {
    return 'draft';
  }

  @Query()
  money(): Maybe<GqlOutput<typeof PolicyMoneyScalar>> {
    return { cents: 123 };
  }

  @Query()
  staged(): Staged {
    return 'ready';
  }
}

@Resolver()
class DeclaredPropertyEnumResolver {
  @Query()
  article(): EditorialArticle {
    return { status: 'draft' };
  }

  @Query()
  articleStatus(): ArticleStatus {
    return 'published';
  }
}

@Resolver()
class EnumMemberResolver {
  @Query()
  open(): PolicyStatus.Open {
    return PolicyStatus.Open;
  }

  @Query()
  status(): PolicyStatus {
    return PolicyStatus.Closed;
  }

  @Query()
  singleMember(): SingleStatus.Only {
    return SingleStatus.Only;
  }

  @Query()
  singleEnum(): SingleStatus {
    return SingleStatus.Only;
  }
}

it.each([
  [
    NullableWrapperResolver,
    ['account: Account\n', 'status: ArticleStatus\n', 'money: PolicyMoney\n', 'staged: Staged\n'],
  ],
  [
    DeclaredPropertyEnumResolver,
    [
      'type EditorialArticle {\n  status: ArticleStatus!',
      'articleStatus: ArticleStatus!',
      'enum ArticleStatus {',
    ],
  ],
  [
    EnumMemberResolver,
    [
      'open: PolicyStatusOpen!',
      'status: PolicyStatus!',
      'singleMember: SingleStatus!',
      'singleEnum: SingleStatus!',
      'enum PolicyStatusOpen {\n  OPEN\n}',
    ],
  ],
])('preserves declared GraphQL enums and types for %p', async (resolver, snippets) => {
  const sdl = await generateSdlForResolvers([resolver], { tsconfig, scalars: [PolicyMoneyScalar] });
  for (const snippet of snippets) expect(sdl).toContain(snippet);
});

type MoneyFor<_Tag> = GqlOutput<typeof PolicyMoneyScalar>;
type OptionalPrice = { readonly price?: GqlOutput<typeof PolicyMoneyScalar> };
type TaggedPrice = { readonly price: MoneyFor<'total'> };

@Resolver()
class OptionalScalarResolver {
  @Query()
  optional(): OptionalPrice {
    return {};
  }
}

@Resolver()
class PhantomScalarResolver {
  @Query()
  tagged(): TaggedPrice {
    return { price: { cents: 300 } };
  }
}

it.each([
  [OptionalScalarResolver, 'price: PolicyMoney\n'],
  [PhantomScalarResolver, 'price: PolicyMoney!'],
])('keeps GqlOutput annotations for %p', async (resolver, field) => {
  const sdl = await generateSdlForResolvers([resolver], { tsconfig, scalars: [PolicyMoneyScalar] });
  expect(sdl).toContain(field);
});

type ExcludedPet =
  | { readonly meow: string; readonly bark?: never }
  | { readonly bark: string; readonly meow?: never };

type NullableDiscriminant =
  | { readonly kind: 'a' | null; readonly value: string }
  | { kind: 'b'; readonly value: string };

class AutoAccessorPet {
  accessor kind: 'accessor' = 'accessor';
  readonly tag = 'first';
}

class GetterPet {
  get kind(): 'getter' {
    return 'getter';
  }
  readonly tag = 'second';
}

type AccessorPet = AutoAccessorPet | GetterPet;
type NormalizedMembers = { tag: 'a-b'; value: string } | { tag: 'a_b'; value: string };

@Resolver()
class ExcludedPetResolver {
  @Query()
  pets(): ExcludedPet[] {
    const cat: ExcludedPet = { meow: 'nyan' };
    Object.defineProperty(cat, 'bark', { value: undefined });
    return [cat, { bark: 'woof' }];
  }
}

@Resolver()
class NullableDiscriminantResolver {
  @Query()
  values(): NullableDiscriminant[] {
    return [
      { kind: null, value: 'null' },
      { kind: 'a', value: 'a' },
      { kind: 'b', value: 'b' },
    ];
  }
}

@Resolver()
class AccessorPetResolver {
  @Query()
  pets(): AccessorPet[] {
    return [new AutoAccessorPet(), new GetterPet()];
  }
}

@Resolver()
class NormalizedMemberResolver {
  @Query()
  members(): NormalizedMembers[] {
    return [
      { tag: 'a-b', value: 'dash' },
      { tag: 'a_b', value: 'underscore' },
    ];
  }
}

it.each([
  [
    ExcludedPetResolver,
    '{ pets { __typename } }',
    { pets: [{ __typename: 'ExcludedPetMeow' }, { __typename: 'ExcludedPetBark' }] },
  ],
  [
    NullableDiscriminantResolver,
    '{ values { __typename } }',
    {
      values: [
        { __typename: 'NullableDiscriminantKindAOrNull' },
        { __typename: 'NullableDiscriminantKindAOrNull' },
        { __typename: 'NullableDiscriminantKindB' },
      ],
    },
  ],
  [
    AccessorPetResolver,
    '{ pets { __typename ... on AutoAccessorPet { accessorKind: kind } ... on GetterPet { getterKind: kind } } }',
    {
      pets: [
        { __typename: 'AutoAccessorPet', accessorKind: 'ACCESSOR' },
        { __typename: 'GetterPet', getterKind: 'GETTER' },
      ],
    },
  ],
])('resolves each runtime union member for %p', async (resolver, query, data) => {
  const runtime = await generateGraphqlRuntimeForResolvers([resolver], { tsconfig });
  const prebuilt = parseGraphqlPrebuiltEntry({
    runtime: JSON.parse(JSON.stringify(runtime)),
    resolversHash: 'hash',
  });
  if (!prebuilt) throw new Error('Expected prebuilt entry');
  const result = await executeGraphqlRequest({
    runtime: prebuilt.runtime,
    resolvers: [resolver],
    resolveResolver: (Cls) => new Cls(),
    request: { query },
  });
  expect(result).toEqual({ data });
});

it('makes normalized anonymous union member names distinct', async () => {
  const sdl = await generateSdlForResolvers([NormalizedMemberResolver], { tsconfig });
  const union = buildSchema(sdl).getType('NormalizedMembers');
  if (!(union instanceof GraphQLUnionType)) throw new Error('Expected a union');
  expect(new Set(union.getTypes().map((member) => member.name)).size).toBe(2);
});

@Resolver()
class StructuralUnionResolver {
  @Query()
  pet(): { readonly meow: string } | { readonly bark: string } {
    const both = { meow: 'nyan', bark: 'woof' };
    return both;
  }
}

@Resolver()
class TemplateOverlapResolver {
  @Query()
  match(): { kind: `a${string}`; first: string } | { kind: 'ab'; second: string } {
    const both = { kind: 'ab', first: '', second: '' } as const;
    return both;
  }
}

@Resolver()
class NonFiniteResolver {
  @Query()
  overflow(): 1e999 {
    return Number.POSITIVE_INFINITY as 1e999;
  }
}

@Resolver()
class NonFiniteDiscriminantResolver {
  @Query()
  overflow(): { kind: 1e999; name: string } | { kind: 1; name: string } {
    return { kind: Number.POSITIVE_INFINITY as 1e999, name: 'overflow' };
  }
}

class PrivateOutput {
  readonly public: boolean;
  constructor(private readonly secret: string) {
    this.public = this.secret.length > 0;
  }
}

class ProtectedOutput {
  readonly public: boolean;
  constructor(protected readonly secret: string) {
    this.public = this.secret.length > 0;
  }
}

class HashPrivateOutput {
  readonly #secret = true;
  readonly public = this.#secret;
}

@Resolver()
class PrivateOutputResolver {
  @Query()
  privateOutput(): PrivateOutput {
    return new PrivateOutput('hidden');
  }
}

@Resolver()
class ProtectedOutputResolver {
  @Query()
  protectedOutput(): ProtectedOutput {
    return new ProtectedOutput('hidden');
  }
}

@Resolver()
class HashPrivateOutputResolver {
  @Query()
  hashPrivateOutput(): HashPrivateOutput {
    return new HashPrivateOutput();
  }
}

it.each([
  [StructuralUnionResolver, /cannot distinguish/i],
  [TemplateOverlapResolver, /cannot distinguish/i],
  [NonFiniteResolver, /non-finite.+Query.overflow/i],
  [NonFiniteDiscriminantResolver, /non-finite.+Query.overflow/i],
  [PrivateOutputResolver, /non-public.+secret/i],
  [ProtectedOutputResolver, /non-public.+secret/i],
  [HashPrivateOutputResolver, /non-public.+secret/i],
])('rejects output that cannot be represented for %p', async (resolver, diagnostic) => {
  await expect(generateSdlForResolvers([resolver], { tsconfig })).rejects.toThrow(diagnostic);
});
