import * as inspection from '@zeltjs/decorator-metadata/inspect';
import type { GqlOutput, ID as GraphqlId } from '@zeltjs/graphql';
import {
  args,
  gqlScalar,
  Mutation as MutationDecorator,
  Query as QueryDecorator,
  Relation,
  ResolveMultiField,
  Resolver,
} from '@zeltjs/graphql';
import { object } from 'valibot';
import { describe, expect, it } from 'vitest';
import { tsconfig } from '../../test/fixtures/tsconfig';
import { generateGraphqlRuntimeForResolvers } from './codegen';

const generate = (resolvers: Parameters<typeof generateGraphqlRuntimeForResolvers>[0]) =>
  generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
type Runtime = Awaited<ReturnType<typeof generate>>;
const modelIn = (runtime: Runtime, name: string) => runtime.models?.[name];
const fieldIn = (runtime: Runtime, owner: string, name: string) =>
  runtime.modelFields?.[owner]?.[name];
const providerFor = (runtime: Runtime, model: string, key: string) => {
  const definition = modelIn(runtime, model);
  return definition?.kind === 'grouped'
    ? definition.providers.find((p) => p.outputs.includes(key))
    : undefined;
};
const propertyIn = (runtime: Runtime, model: string, name: string) =>
  modelIn(runtime, model)?.properties.find((property) => property.name === name);
const propertyNames = (runtime: Runtime, model: string) =>
  modelIn(runtime, model)?.properties.map((property) => property.name);
const hasQuery = (runtime: Runtime, name: string) =>
  Object.hasOwn(runtime.modelFields?.['Query'] ?? {}, name);

// Identity model: only `id` is known, every other field resolves from it.
type Member = { readonly id: GraphqlId; readonly name: string };
@Resolver()
class MemberResolver {
  @QueryDecorator()
  member(): Pick<Member, 'id'> {
    return { id: 'm1' };
  }
  @ResolveMultiField()
  name(parent: Pick<Member, 'id'>): Pick<Member, 'name'> {
    return { name: `Member ${parent.id}` };
  }
}

// Provided model: the provider's Pick declares which properties it supplies.
type Author = {
  readonly id: GraphqlId;
  readonly name: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly $familyNameFirst: boolean;
  readonly posts: readonly Article[];
  readonly mentor: Author | null;
};
type Article = {
  readonly id: GraphqlId;
  readonly title: string;
  readonly author: Author;
  readonly $authorId: Author['id'];
};
@Resolver()
class AuthorResolver {
  @QueryDecorator()
  authors(): Promise<readonly (Pick<Author, 'id'> | null)[] | null> {
    return Promise.resolve(null);
  }
  @ResolveMultiField()
  values(
    _refs: readonly Pick<Author, 'id'>[],
  ): ReadonlyMap<Author['id'], Pick<Author, 'id' | 'firstName' | 'lastName' | '$familyNameFirst'>> {
    return new Map();
  }
  @ResolveMultiField()
  name(author: Pick<Author, 'firstName' | 'lastName' | '$familyNameFirst'>): Pick<Author, 'name'> {
    return { name: author.$familyNameFirst ? author.lastName : author.firstName };
  }
  @Relation()
  posts(
    _parents: readonly Pick<Author, 'id'>[],
  ): Promise<ReadonlyMap<Author['id'], readonly Pick<Article, 'id'>[]>> {
    return Promise.resolve(new Map());
  }
  @Relation()
  mentor(_author: Pick<Author, 'id'>): Pick<Author, 'id'> | null {
    return null;
  }
}
@Resolver()
class ArticleResolver {
  @ResolveMultiField()
  values(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
    throw new Error('not found');
  }
  @Relation()
  author(article: Pick<Article, '$authorId'>): Pick<Author, 'id'> {
    return { id: article.$authorId };
  }
}

// A Pick over all model keys supplies every declared property.
type Sample = {
  readonly id: string;
  readonly flag: boolean | null;
  readonly optional?: number;
  readonly maybe: string | undefined;
  readonly both: string | null | undefined;
  readonly tags: readonly (string | null)[];
  readonly $secret: { readonly token: string };
};
@Resolver()
class SampleResolver {
  @QueryDecorator('constructor')
  another(): Pick<Sample, 'id'> {
    return { id: '2' };
  }
  @QueryDecorator('toString')
  sample(): Pick<Sample, 'id'> {
    return { id: '1' };
  }
  @ResolveMultiField()
  load(_ref: Pick<Sample, 'id'>): Promise<Pick<Sample, keyof Sample>> {
    return Promise.reject(new Error('not found'));
  }
}

// Batch computed fields publish the per-parent type of each Map value.
type Counter = { readonly id: string; readonly labels: readonly (string | null)[] };
@Resolver()
class CounterResolver {
  @QueryDecorator()
  counter(): Pick<Counter, 'id'> {
    return { id: '1' };
  }
  @ResolveMultiField()
  labels(
    _parents: readonly Pick<Counter, 'id'>[],
  ): Promise<ReadonlyMap<Counter['id'], Pick<Counter, 'labels'>>> {
    return Promise.resolve(new Map());
  }
}

type Thing = { readonly id: string; readonly label: string; readonly $code: string };
type ThingRef = Pick<Thing, 'id'>;
type Other = { readonly id: string };
const rejecting = {
  batchWithoutId: (() => {
    @Resolver()
    class BatchWithoutId {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> {
        throw new Error('not found');
      }
      @ResolveMultiField()
      label(
        _parents: readonly Pick<Thing, '$code'>[],
      ): ReadonlyMap<Thing['id'], Pick<Thing, 'label'>> {
        return new Map();
      }
    }
    return BatchWithoutId;
  })(),
  queryReturnsData: (() => {
    @Resolver()
    class QueryReturnsData {
      @QueryDecorator()
      thing(): Pick<Thing, 'id' | 'label'> {
        return { id: '1', label: '' };
      }
    }
    return QueryReturnsData;
  })(),
  fakeMap: (() => {
    @Resolver()
    class FakeMap {
      @ResolveMultiField()
      load(_refs: readonly Pick<Thing, 'id'>[]): { get(key: string): Thing | null } {
        return { get: () => null };
      }
    }
    return FakeMap;
  })(),
  wrongMapKey: (() => {
    @Resolver()
    class WrongMapKey {
      @ResolveMultiField()
      load(_refs: readonly Pick<Thing, 'id'>[]): ReadonlyMap<number, Thing> {
        return new Map();
      }
    }
    return WrongMapKey;
  })(),
  promiseMapValues: (() => {
    @Resolver()
    class PromiseMapValues {
      @ResolveMultiField()
      load(_refs: readonly Pick<Thing, 'id'>[]): ReadonlyMap<Thing['id'], Promise<Thing>> {
        return new Map();
      }
    }
    return PromiseMapValues;
  })(),
  duplicateProvider: (() => {
    @Resolver()
    class DuplicateProvider {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> {
        throw new Error('not found');
      }
    }
    return DuplicateProvider;
  })(),
  numericId: (() => {
    type NumericId = { readonly id: number };
    @Resolver()
    class NumericIdResolver {
      @QueryDecorator()
      numeric(): Pick<NumericId, 'id'> {
        return { id: 1 };
      }
    }
    return NumericIdResolver;
  })(),
  unsupportedProperty: (() => {
    type Status = { readonly id: string; readonly state: 'on' | 'off' };
    @Resolver()
    class UnsupportedProperty {
      @ResolveMultiField()
      load(_ref: Pick<Status, 'id'>): Pick<Status, keyof Status> {
        throw new Error('not found');
      }
    }
    return UnsupportedProperty;
  })(),
  undeclaredField: (() => {
    @Resolver()
    class UndeclaredField {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> {
        throw new Error('not found');
      }
      @ResolveMultiField()
      extra(_parent: Pick<Thing, 'id'>): string {
        return '';
      }
    }
    return UndeclaredField;
  })(),
  nullableProvider: (() => {
    @Resolver()
    class NullableProvider {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> | null {
        return null;
      }
    }
    return NullableProvider;
  })(),
  dependencyCycle: (() => {
    type Loop = { readonly id: string; readonly first: string; readonly second: string };
    @Resolver()
    class DependencyCycle {
      @QueryDecorator()
      loop(): Pick<Loop, 'id'> {
        return { id: '1' };
      }
      @ResolveMultiField()
      first(parent: Pick<Loop, 'second'>): Pick<Loop, 'first'> {
        return { first: parent.second };
      }
      @ResolveMultiField()
      second(parent: Pick<Loop, 'first'>): Pick<Loop, 'second'> {
        return { second: parent.first };
      }
    }
    return DependencyCycle;
  })(),
  relationDependency: (() => {
    type Node = { readonly id: string; readonly up: Node | null; readonly label: string };
    @Resolver()
    class RelationDependency {
      @QueryDecorator()
      node(): Pick<Node, 'id'> {
        return { id: '1' };
      }
      @Relation()
      up(_node: Pick<Node, 'id'>): Pick<Node, 'id'> | null {
        return null;
      }
      @ResolveMultiField()
      label(node: Pick<Node, 'up'>): Pick<Node, 'label'> {
        return { label: String(node.up) };
      }
    }
    return RelationDependency;
  })(),
  unsuppliedDependency: (() => {
    @Resolver()
    class UnsuppliedDependency {
      @QueryDecorator()
      thing(): Pick<Thing, 'id'> {
        return { id: '1' };
      }
      @ResolveMultiField()
      label(parent: Pick<Thing, '$code'>): Pick<Thing, 'label'> {
        return { label: parent.$code };
      }
    }
    return UnsuppliedDependency;
  })(),
  computedMismatch: (() => {
    type Score = { readonly id: string; readonly value: number };
    @Resolver()
    class ComputedMismatch {
      @QueryDecorator()
      score(): Pick<Score, 'id'> {
        return { id: '1' };
      }
      @ResolveMultiField()
      value(_parent: Pick<Score, 'id'>): string {
        return '';
      }
    }
    return ComputedMismatch;
  })(),
  computedRelation: (() => {
    @Resolver()
    class ComputedRelation {
      @ResolveMultiField()
      load(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
        throw new Error('not found');
      }
      @ResolveMultiField()
      author(_parent: Pick<Article, 'id'>): Pick<Article, 'author'> {
        throw new Error('not called');
      }
    }
    return ComputedRelation;
  })(),
  relationTarget: (() => {
    @Resolver()
    class RelationTarget {
      @ResolveMultiField()
      load(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
        throw new Error('not found');
      }
      @Relation()
      author(_parent: Pick<Article, 'id'>): Pick<Other, 'id'> {
        return { id: '' };
      }
    }
    return RelationTarget;
  })(),
  relationNullability: (() => {
    @Resolver()
    class RelationNullability {
      @ResolveMultiField()
      load(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
        throw new Error('not found');
      }
      @Relation()
      author(_parent: Pick<Article, 'id'>): Pick<Author, 'id'> | null {
        return null;
      }
    }
    return RelationNullability;
  })(),
  relationShape: (() => {
    @Resolver()
    class RelationShape {
      @ResolveMultiField()
      load(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
        throw new Error('not found');
      }
      @Relation()
      author(_parent: Pick<Article, 'id'>): readonly Pick<Author, 'id'>[] {
        return [];
      }
    }
    return RelationShape;
  })(),
  missingResolver: (() => {
    @Resolver()
    class MissingResolver {
      @QueryDecorator()
      thing(): Pick<Thing, 'id'> {
        return { id: '1' };
      }
    }
    return MissingResolver;
  })(),
  suppliedTwice: (() => {
    @Resolver()
    class SuppliedTwice {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> {
        throw new Error('not found');
      }
      @ResolveMultiField()
      label(_parent: Pick<Thing, 'id'>): Pick<Thing, 'label'> {
        return { label: '' };
      }
    }
    return SuppliedTwice;
  })(),
  resolvedTwice: (() => {
    @Resolver()
    class ResolvedTwice {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, 'id' | '$code'> {
        throw new Error('not found');
      }
      @ResolveMultiField()
      label(_parent: Pick<Thing, 'id'>): Pick<Thing, 'label'> {
        return { label: '' };
      }
      @ResolveMultiField()
      other(_parent: Pick<Thing, 'id'>): Pick<Thing, 'label'> {
        return { label: '' };
      }
    }
    return ResolvedTwice;
  })(),
  sameName: (() => {
    type Member = { readonly id: string };
    @Resolver()
    class SameName {
      @QueryDecorator()
      otherMember(): Pick<Member, 'id'> {
        return { id: '1' };
      }
    }
    return SameName;
  })(),
  reservedField: (() => {
    @Resolver()
    class ReservedField {
      @QueryDecorator('__reserved')
      member(): Pick<Member, 'id'> {
        return { id: '1' };
      }
    }
    return ReservedField;
  })(),
  undefinedProvider: (() => {
    @Resolver()
    class UndefinedProvider {
      @ResolveMultiField()
      load(_ref: Pick<Thing, 'id'>): Pick<Thing, keyof Thing> | undefined {
        throw new Error('not found');
      }
    }
    return UndefinedProvider;
  })(),
  undefinedRelation: (() => {
    @Resolver()
    class UndefinedRelation {
      @ResolveMultiField()
      load(_ref: Pick<Article, 'id'>): Pick<Article, 'id' | 'title' | '$authorId'> {
        throw new Error('not found');
      }
      @Relation()
      author(_parent: Pick<Article, 'id'>): Pick<Author, 'id'> | undefined {
        return undefined;
      }
    }
    return UndefinedRelation;
  })(),
  fieldArgs: (() => {
    @Resolver()
    class FieldArgs {
      @QueryDecorator()
      member(): Pick<Member, 'id'> {
        return { id: 'm1' };
      }
      @ResolveMultiField()
      name(_parent: Pick<Member, 'id'>, _input = args(object({}))): Member['name'] {
        return '';
      }
    }
    return FieldArgs;
  })(),
  inheritedOwner: (() => {
    @Resolver()
    class InheritedOwner {
      @QueryDecorator()
      owner(): Pick<constructor, 'id'> {
        return { id: '1' };
      }
    }
    return InheritedOwner;
  })(),
};

// Direct operations can sit beside model operations in one resolver class.
@Resolver()
class MixedOperationsResolver {
  @QueryDecorator()
  member(): Pick<Member, 'id'> {
    return { id: '1' };
  }
  @QueryDecorator()
  health(): { readonly status: boolean } {
    return { status: true };
  }
  @ResolveMultiField()
  name(parent: Pick<Member, 'id'>): Pick<Member, 'name'> {
    return { name: parent.id };
  }
  @MutationDecorator()
  rename(): string {
    return '';
  }
}

// A model named like an Object.prototype key must not find inherited fields.
type constructor = { readonly id: string; readonly name: string };

// Aliases of Pick name the same contract as the direct form, and a provider that always finds
// its data need not declare null.
type ThingCode = Pick<Thing, 'id' | '$code'>;
type CodeOf<Model extends { readonly $code: string }> = Pick<Model, '$code'>;
type Chain = { readonly id: GraphqlId; readonly first: string; readonly second: string };
@Resolver()
class ChainResolver {
  @QueryDecorator()
  chain(): Pick<Chain, 'id'> {
    return { id: '1' };
  }
  @ResolveMultiField()
  second(chain: Pick<Chain, 'first'>): Pick<Chain, 'second'> {
    return { second: chain.first.toUpperCase() };
  }
  @ResolveMultiField()
  first(chain: Pick<Chain, 'id'>): Pick<Chain, 'first'> {
    return { first: chain.id };
  }
}
@Resolver()
class ProviderWithoutIdResolver {
  @ResolveMultiField()
  load(
    _refs: readonly Pick<Thing, 'id'>[],
  ): ReadonlyMap<Thing['id'], Pick<Thing, 'label' | '$code'>> {
    return new Map();
  }
}
@Resolver()
class AliasedThingResolver {
  @QueryDecorator()
  thing(): ThingRef {
    return { id: '1' };
  }
  @ResolveMultiField()
  load(ref: ThingRef): ThingCode {
    return { id: ref.id, $code: '' };
  }
  @ResolveMultiField()
  label(parent: CodeOf<Thing>): Pick<Thing, 'label'> {
    return { label: parent.$code };
  }
}

// A self relation references its model as both parent and target before anything else does.
type Employee = { readonly id: GraphqlId; readonly manager: Employee | null };
@Resolver()
class EmployeeResolver {
  @Relation()
  manager(_parent: Pick<Employee, 'id'>): Pick<Employee, 'id'> | null {
    return null;
  }
  @QueryDecorator()
  employee(): Pick<Employee, 'id'> {
    return { id: 'e1' };
  }
}

// The runtime keys of computed names and the single implementation of overloads are analyzed.
@Resolver()
class MethodShapeResolver {
  load(_ref: Pick<Thing, 'id'>): Pick<Thing, 'id' | '$code'> | null;
  @ResolveMultiField()
  load(_ref: Pick<Thing, 'id'>): Pick<Thing, 'id' | '$code'> {
    throw new Error('not found');
  }
  @QueryDecorator()
  thing(): Pick<Thing, 'id'> {
    return { id: '1' };
  }
  @ResolveMultiField()
  ['label'](parent: Pick<Thing, '$code'>): Pick<Thing, 'label'> {
    return { label: parent.$code };
  }
}

type Query = { id: string };
@Resolver()
class CollisionQueryResolver {
  @ResolveMultiField()
  load(_ref: Pick<Query, 'id'>): Pick<Query, keyof Query> {
    throw new Error('not found');
  }
}
type Mutation = { id: string };
@Resolver()
class CollisionMutationResolver {
  @ResolveMultiField()
  load(_ref: Pick<Mutation, 'id'>): Pick<Mutation, keyof Mutation> {
    throw new Error('not found');
  }
}
type Subscription = { id: string };
@Resolver()
class CollisionSubscriptionResolver {
  @ResolveMultiField()
  load(_ref: Pick<Subscription, 'id'>): Pick<Subscription, keyof Subscription> {
    throw new Error('not found');
  }
}
type ID = { id: string };
@Resolver()
class CollisionIDResolver {
  @ResolveMultiField()
  load(_ref: Pick<ID, 'id'>): Pick<ID, keyof ID> {
    throw new Error('not found');
  }
}
type String = { id: string };
@Resolver()
class CollisionStringResolver {
  @ResolveMultiField()
  load(_ref: Pick<String, 'id'>): Pick<String, keyof String> {
    throw new Error('not found');
  }
}
type Int = { id: string };
@Resolver()
class CollisionIntResolver {
  @ResolveMultiField()
  load(_ref: Pick<Int, 'id'>): Pick<Int, keyof Int> {
    throw new Error('not found');
  }
}
type Float = { id: string };
@Resolver()
class CollisionFloatResolver {
  @ResolveMultiField()
  load(_ref: Pick<Float, 'id'>): Pick<Float, keyof Float> {
    throw new Error('not found');
  }
}
type Boolean = { id: string };
@Resolver()
class CollisionBooleanResolver {
  @ResolveMultiField()
  load(_ref: Pick<Boolean, 'id'>): Pick<Boolean, keyof Boolean> {
    throw new Error('not found');
  }
}
type $User = { id: string };
@Resolver()
class CollisionDollarUserResolver {
  @ResolveMultiField()
  load(_ref: Pick<$User, 'id'>): $User {
    throw new Error('not found');
  }
}

describe('model code generation', () => {
  it('preserves all model bindings across concurrent generations with a cleared cache', async () => {
    const pending = generate([AuthorResolver, ArticleResolver, MemberResolver]);
    inspection.clearProgramCache(tsconfig);
    const [first, second] = await Promise.all([pending, generate([MemberResolver])]);
    expect(Object.keys(first.models ?? {})).toEqual(['Author', 'Article', 'Member']);
    expect(second.models?.['Member']).toEqual(first.models?.['Member']);
    expect(second.modelFields?.['Member']).toEqual(first.modelFields?.['Member']);
  });

  it('resolves an identity model from its id without a provider', async () => {
    const runtime = await generate([MemberResolver]);
    expect(runtime.schemaSdl).toContain('type Query {\n  member: Member!\n}');
    expect(runtime.schemaSdl).toContain('type Member {\n  id: ID!\n  name: String!\n}');
    expect(providerFor(runtime, 'Member', 'name')).toMatchObject({
      dependencies: ['id'],
      mode: 'single',
      outputs: ['name'],
    });
  });

  it('publishes provided properties, computed fields and relations declared in the model', async () => {
    const runtime = await generate([AuthorResolver, ArticleResolver]);
    expect(runtime.schemaSdl).toContain('authors: [Author]');
    expect(runtime.schemaSdl).toContain('posts: [Article!]!');
    expect(runtime.schemaSdl).toContain('mentor: Author\n');
    expect(runtime.schemaSdl).toContain('author: Author!');
    expect(runtime.schemaSdl).toContain('firstName: String!');
    expect(runtime.schemaSdl).toContain('name: String!');
    expect(runtime.schemaSdl).not.toContain('$');
    expect(providerFor(runtime, 'Author', 'firstName')).toMatchObject({
      provider: { resolver: 'AuthorResolver', method: 'values' },
      mode: 'batch',
    });
    expect(propertyNames(runtime, 'Author')).toEqual([
      'id',
      'firstName',
      'lastName',
      '$familyNameFirst',
      'name',
    ]);
    expect(fieldIn(runtime, 'Author', 'posts')).toEqual({
      kind: 'relation',
      target: 'Article',
      shape: { kind: 'many', nullable: false, itemNullable: false },
      dependencies: ['id'],
      mode: 'batch',
    });
    expect(fieldIn(runtime, 'Article', 'author')).toMatchObject({
      dependencies: ['$authorId'],
      mode: 'single',
    });
    expect(fieldIn(runtime, 'Query', 'authors')).toMatchObject({
      shape: { kind: 'many', nullable: true, itemNullable: true },
    });
  });

  it('maps declared property types and keeps private data opaque', async () => {
    const runtime = await generate([SampleResolver]);
    const property = (name: string) => propertyIn(runtime, 'Sample', name);
    expect(providerFor(runtime, 'Sample', 'maybe')).toMatchObject({ mode: 'single' });
    expect(property('id')?.value).toEqual({ kind: 'scalar', name: 'string' });
    expect(property('maybe')?.value).toEqual({
      kind: 'optional',
      inner: { kind: 'scalar', name: 'string' },
    });
    expect(property('both')?.value).toEqual({
      kind: 'optional',
      inner: { kind: 'nullable', inner: { kind: 'scalar', name: 'string' } },
    });
    expect(property('$secret')?.value.kind).toBe('opaque');
    expect(runtime.schemaSdl).toContain('id: String!');
    expect(runtime.schemaSdl).toContain('flag: Boolean\n');
    expect(runtime.schemaSdl).toContain('optional: Float\n');
    expect(runtime.schemaSdl).toContain('tags: [String]!');
    expect(hasQuery(runtime, 'toString')).toBe(true);
    expect(hasQuery(runtime, 'constructor')).toBe(true);
  });

  it('publishes the per-parent type of batch computed fields', async () => {
    const runtime = await generate([CounterResolver]);
    expect(runtime.schemaSdl).toContain('labels: [String]!');
    expect(runtime.schemaSdl).not.toContain('Map');
    expect(providerFor(runtime, 'Counter', 'labels')).toMatchObject({ mode: 'batch' });
  });

  it('analyzes computed method names and overloaded methods once', async () => {
    const runtime = await generate([MethodShapeResolver]);
    expect(propertyNames(runtime, 'Thing')).toEqual(['id', '$code', 'label']);
    expect(providerFor(runtime, 'Thing', 'label')).toMatchObject({ dependencies: ['$code'] });
  });

  it('accepts a provider Pick without id because the id is its input', async () => {
    const runtime = await generate([ProviderWithoutIdResolver]);
    expect(propertyNames(runtime, 'Thing')).toEqual(['id', '$code', 'label']);
  });

  it('accepts aliased Picks and a provider without null', async () => {
    const runtime = await generate([AliasedThingResolver]);
    expect(hasQuery(runtime, 'thing')).toBe(true);
    expect(propertyNames(runtime, 'Thing')).toEqual(['id', '$code', 'label']);
    expect(providerFor(runtime, 'Thing', 'label')).toMatchObject({ dependencies: ['$code'] });
  });

  it('accepts a computed field depending on another computed field', async () => {
    const runtime = await generate([ChainResolver]);
    expect(providerFor(runtime, 'Chain', 'second')).toMatchObject({
      dependencies: ['first'],
    });
  });

  it('analyzes a self relation declared before any other reference to its model', async () => {
    const runtime = await generate([EmployeeResolver]);
    expect(fieldIn(runtime, 'Employee', 'manager')).toMatchObject({
      kind: 'relation',
      target: 'Employee',
    });
  });

  it('serves direct @Query and @Mutation beside model operations in one resolver class', async () => {
    const runtime = await generate([MixedOperationsResolver]);
    expect(runtime.schemaSdl).toContain('member: Member!');
    expect(runtime.schemaSdl).toContain('health: HealthPayload!');
    expect(runtime.schemaSdl).toContain('type Mutation {\n  rename: String!\n}');
    expect(runtime.schemaSdl).toContain('type Member {\n  id: ID!\n  name: String!\n}');
  });

  it.each([
    ['a batch parent without id', [rejecting.batchWithoutId], 'batch parent Pick requires id'],
    ['a query returning data', [rejecting.queryReturnsData], "must return Pick<Model, 'id'>"],
    ['a Map look-alike', [rejecting.fakeMap], 'batch methods must return a Map'],
    ['a Map keyed by another type', [rejecting.wrongMapKey], 'Map key must match model id type'],
    ['Promise Map values', [rejecting.promiseMapValues], 'batch Map values cannot be Promise'],
    [
      'overlapping providers for one model',
      [rejecting.duplicateProvider, rejecting.suppliedTwice],
      'duplicate field Thing.',
    ],
    ['a numeric id', [rejecting.numericId], 'requires a non-null scalar id'],
    ['a literal union property', [rejecting.unsupportedProperty], 'unsupported public property'],
    ['an undeclared field', [rejecting.undeclaredField], 'provider result must be'],
    ['an unsupplied dependency', [rejecting.unsuppliedDependency], 'unknown source dependency'],
    ['a provider returning null', [rejecting.nullableProvider], 'provider result cannot be null'],
    ['a computed dependency cycle', [rejecting.dependencyCycle], 'dependency cycle Loop.first'],
    ['a dependency on a relation', [rejecting.relationDependency], 'dependency up is a relation'],
    ['a mismatched computed type', [rejecting.computedMismatch], 'provider result must be'],
    [
      'a computed model reference',
      [rejecting.computedRelation],
      'unsupported public property Article.author',
    ],
    [
      'a relation to another model',
      [rejecting.relationTarget, AuthorResolver],
      'is not a Other relation',
    ],
    [
      'a nullable relation into a non-null field',
      [rejecting.relationNullability, AuthorResolver],
      'does not fit',
    ],
    [
      'a list relation into a single field',
      [rejecting.relationShape, AuthorResolver],
      'does not fit',
    ],
    ['a property without resolver', [rejecting.missingResolver], 'Thing.label has no resolver'],
    ['a field the provider supplies', [rejecting.suppliedTwice], 'duplicate field Thing.label'],
    ['a field resolved twice', [rejecting.resolvedTwice], 'duplicate field Thing.label'],
    ['two model types named alike', [MemberResolver, rejecting.sameName], 'already named Member'],
    ['an invalid field name', [rejecting.reservedField], 'invalid GraphQL field name'],
    ['a provider returning undefined', [rejecting.undefinedProvider], 'provider result must be'],
    [
      'a relation returning undefined',
      [rejecting.undefinedRelation, AuthorResolver],
      'references cannot be undefined',
    ],
    [
      'args() on a model field method',
      [rejecting.fieldArgs],
      'FieldArgs.name: args() is not supported on model field methods',
    ],
    [
      'a property shadowed by Object.prototype',
      [rejecting.inheritedOwner],
      'constructor.name has no resolver',
    ],
  ])('rejects %s', async (_name, resolvers, message) => {
    await expect(generate(resolvers)).rejects.toThrow(message);
  });

  it.each([
    CollisionQueryResolver,
    CollisionMutationResolver,
    CollisionSubscriptionResolver,
    CollisionIDResolver,
    CollisionStringResolver,
    CollisionIntResolver,
    CollisionFloatResolver,
    CollisionBooleanResolver,
    CollisionDollarUserResolver,
  ])('rejects reserved or invalid model names: %s', async (resolver) => {
    await expect(generate([resolver])).rejects.toThrow();
  });
});

type AccountState = 'active' | 'disabled';

@Resolver()
class EnumRootResolver {
  @QueryDecorator()
  accountState(): AccountState {
    return 'active';
  }

  @QueryDecorator()
  accountStates(): readonly AccountState[] {
    return ['active'];
  }
}

type MoneyValue = {
  readonly cents: number;
};

export const MoneyScalar = gqlScalar('Money', {
  serialize: (value: MoneyValue) => value.cents,
});

type PricePublic = {
  readonly label: string;
  readonly amount: GqlOutput<typeof MoneyScalar>;
};

@Resolver()
class ScalarResolver {
  @QueryDecorator()
  price(): PricePublic {
    return { label: 'subtotal', amount: { cents: 1299 } };
  }
}

type ProductSearchResult = {
  readonly productId: string;
  readonly name: string;
};

type CategorySearchResult = {
  readonly categoryId: string;
  readonly label: string;
};

type SearchResult = ProductSearchResult | CategorySearchResult;

@Resolver()
class SearchResolver {
  @QueryDecorator()
  search(): readonly SearchResult[] {
    return [];
  }
}

it('records runtime enum mappings for root fields returning string literal unions', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([EnumRootResolver], {
    tsconfig,
  });

  expect(runtime.schemaSdl).toContain(`type Query {
  accountState: AccountState!
  accountStates: [AccountState!]!
}`);
  expect(runtime.enumFields?.['Query']).toEqual({
    accountState: { active: 'ACTIVE', disabled: 'DISABLED' },
    accountStates: { active: 'ACTIVE', disabled: 'DISABLED' },
  });
});

it('emits custom scalar SDL and runtime refs from GqlOutput scalar fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([ScalarResolver], {
    scalars: [MoneyScalar],
    tsconfig,
  });

  expect(runtime.schemaSdl).toContain('scalar Money');
  expect(runtime.schemaSdl).toContain(`type Query {
  price: PricePublic!
}`);
  expect(runtime.schemaSdl).toContain(`type PricePublic {
  label: String!
  amount: Money!
}`);

  expect(runtime.scalars?.['Money']?.codec.serialize).toBe(MoneyScalar.codec.serialize);
});

it('emits named object union SDL and runtime member fields', async () => {
  const runtime = await generateGraphqlRuntimeForResolvers([SearchResolver], {
    tsconfig,
  });

  expect(runtime.schemaSdl).toContain(`type Query {
  search: [SearchResult!]!
}`);
  expect(runtime.schemaSdl).toContain(
    'union SearchResult = CategorySearchResult | ProductSearchResult',
  );
  expect(runtime.schemaSdl).toContain(`type ProductSearchResult {
  productId: String!
  name: String!
}`);
  expect(runtime.schemaSdl).toContain(`type CategorySearchResult {
  categoryId: String!
  label: String!
}`);
  expect(runtime.unions).toEqual({
    SearchResult: {
      ProductSearchResult: ['productId', 'name'],
      CategorySearchResult: ['categoryId', 'label'],
    },
  });
});

type ContractUser = { id: string; name: string };
@Resolver()
class RequiredArgumentResolver {
  @QueryDecorator()
  user(id: string): Pick<ContractUser, 'id'> {
    return { id };
  }
  @ResolveMultiField()
  load(_ref: Pick<ContractUser, 'id'>): Pick<ContractUser, keyof ContractUser> | null {
    return null;
  }
}
@Resolver()
class UndeclaredRelationResolver {
  @Relation()
  friend(_parent: Pick<ContractUser, 'id'>): Pick<ContractUser, 'id'> | null {
    return null;
  }
}
it('rejects required positional arguments on model queries', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([RequiredArgumentResolver], { tsconfig }),
  ).rejects.toThrow('query parameters require defaults');
});
it('rejects a relation whose field is not declared in the model', async () => {
  await expect(
    generateGraphqlRuntimeForResolvers([UndeclaredRelationResolver], { tsconfig }),
  ).rejects.toThrow('field ContractUser.friend must be declared in ContractUser');
});

type Money = { readonly cents: number };

export const DirectMoneyScalar = gqlScalar('Money', { serialize: (value: Money) => value.cents });

@Resolver()
class DirectDataResolver {
  @QueryDecorator()
  money(): Money {
    return { cents: 100 };
  }
}

@Resolver()
class NamedTypesResolver {
  @QueryDecorator()
  amount(): GqlOutput<typeof DirectMoneyScalar> {
    return { cents: 250 };
  }
}

describe('direct-value @Query', () => {
  it.each([
    ['direct data first', [DirectDataResolver, NamedTypesResolver]],
    ['named types first', [NamedTypesResolver, DirectDataResolver]],
  ] as const)('fails instead of renaming types whose names collide (%s)', async (_, resolvers) => {
    await expect(
      generateGraphqlRuntimeForResolvers(resolvers, {
        tsconfig,
        scalars: [DirectMoneyScalar],
      }),
    ).rejects.toThrow(/type name conflict: Money/);
  });
});
