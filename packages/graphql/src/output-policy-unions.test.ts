import { resolve } from 'node:path';
import { buildSchema, GraphQLUnionType } from 'graphql';
import { expect, it } from 'vitest';
import { executeGraphqlRequest, parseGraphqlPrebuiltEntry } from './graphql-runtime.lib';
import {
  generateGraphqlRuntimeForResolvers,
  generateSdlForResolvers,
} from './graphql-sdl-generator.lib';
import type { ID } from './index';
import { Query, Resolver } from './index';

const tsconfig = resolve(__dirname, '../tsconfig.json');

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

enum Status {
  Active = 'active',
  Inactive = 'inactive',
}

@Resolver()
class EnumAndLiteralOverlapResolver {
  @Query()
  item():
    | { readonly kind: Status; readonly detail: string }
    | { kind: 'active'; readonly detail?: never } {
    return { kind: Status.Active, detail: 'x' };
  }
}

enum OtherStatus {
  Active = 'active',
  Pending = 'pending',
}

@Resolver()
class EnumMembersOverlapResolver {
  @Query()
  item():
    | { readonly kind: Status.Active; readonly detail: string }
    | { readonly kind: OtherStatus.Active; readonly detail?: never } {
    return { kind: Status.Active, detail: 'x' };
  }
}

type ActiveId = ID<'active'> & { readonly brand: unique symbol };

@Resolver()
class BrandedDiscriminantResolver {
  @Query()
  item():
    | { readonly kind: ActiveId; readonly detail: string }
    | { kind: 'active'; readonly detail?: never } {
    return { kind: 'active' as ActiveId, detail: 'x' };
  }
}

@Resolver()
class NonFiniteDiscriminantResolver {
  @Query()
  overflow(): { kind: 1e999; name: string } | { kind: 1; name: string } {
    return { kind: Number.POSITIVE_INFINITY as 1e999, name: 'overflow' };
  }
}

it.each([
  [StructuralUnionResolver, /cannot distinguish/i],
  [TemplateOverlapResolver, /cannot distinguish/i],
  [EnumAndLiteralOverlapResolver, /cannot distinguish.+at runtime/i],
  [EnumMembersOverlapResolver, /cannot distinguish.+at runtime/i],
  [NonFiniteDiscriminantResolver, /non-finite.+Query.overflow/i],
])('rejects output that cannot be represented for %p', async (resolver, diagnostic) => {
  await expect(generateSdlForResolvers([resolver], { tsconfig })).rejects.toThrow(diagnostic);
});

it('rejects union members whose branded and plain discriminants have the same value', async () => {
  await expect(
    generateSdlForResolvers([BrandedDiscriminantResolver], { tsconfig }),
  ).rejects.toThrow(/cannot distinguish.+at runtime/i);
});

it('rejects a scalar discriminant in a prebuilt union manifest', () => {
  expect(
    parseGraphqlPrebuiltEntry({
      resolversHash: 'hash',
      runtime: {
        schemaSdl: 'union Pet = Cat | Dog',
        bindings: {},
        unionLiterals: { Pet: { Cat: { kind: 'cat' }, Dog: { kind: ['dog'] } } },
      },
    }),
  ).toBeUndefined();
});

@Resolver()
class UnnamedEnumCollisionResolver {
  @Query()
  userStatus(): 'on' | 'off' {
    return 'on';
  }

  @Query()
  user(): { readonly status: 'on' | 'off' } {
    return { status: 'off' };
  }
}

it('rejects unnamed enums with the same generated GraphQL name', async () => {
  await expect(
    generateSdlForResolvers([UnnamedEnumCollisionResolver], { tsconfig }),
  ).rejects.toThrow(/GraphQL type name conflict: QueryUserStatus/);
});

enum PolicyStatus {
  Open = 'open',
  Closed = 'closed',
}

enum SingleStatus {
  Only = 'only',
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

it('preserves the names of enums and their members', async () => {
  const sdl = await generateSdlForResolvers([EnumMemberResolver], { tsconfig });
  expect(sdl).toContain('open: PolicyStatusOpen!');
  expect(sdl).toContain('status: PolicyStatus!');
  expect(sdl).toContain('singleMember: SingleStatus!');
  expect(sdl).toContain('singleEnum: SingleStatus!');
  expect(sdl).toContain('enum PolicyStatusOpen {\n  OPEN\n}');
});
