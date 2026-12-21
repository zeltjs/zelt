import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import { createGraphqlExecutor, Mutation, Query, ResolveMultiField, Resolver } from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const generate = (resolver: GraphqlResolverClass) =>
  generateGraphqlRuntimeForResolvers([resolver], { tsconfig });

type Status = 'open' | 'closed';
type UserStatus = Status;
type History = readonly (UserStatus | null)[];
type AsyncHistory = Promise<History>;
type Person = { status: Status };
type Viewer = Person;
type User = { id: string; status: UserStatus; $limit: number; visible: number; unlimited: boolean };
@Resolver()
class Aliases {
  @Query() person(): Person {
    return { status: 'open' };
  }
  @Query() viewer(): Viewer {
    return { status: 'closed' };
  }
  @Query() status(): Status {
    return 'open';
  }
  @Mutation() update(): UserStatus {
    return 'closed';
  }
  @Query() async history(): Promise<readonly (UserStatus | null)[]> {
    return ['open', null];
  }
  @Query() archived(): History {
    return ['closed', null];
  }
  @Query() async recent(): AsyncHistory {
    return ['open'];
  }
  @Query() user(): ModelRef<User> {
    return { id: '1' };
  }
  @ResolveMultiField() load(_row: Pick<User, 'id'>): Pick<User, 'status' | '$limit'> {
    return { status: 'closed', $limit: Infinity };
  }
  @ResolveMultiField() check(row: Pick<User, '$limit'>): Pick<User, 'unlimited'> {
    return { unlimited: row.$limit === Infinity };
  }
  @ResolveMultiField() expose(row: Pick<User, '$limit'>): Pick<User, 'visible'> {
    return { visible: row.$limit };
  }
}
it('reuses resolved types across operations, nested lists and model fields', async () => {
  const runtime = await generate(Aliases);
  expect(runtime.schemaSdl).not.toMatch(/\b(?:Viewer|UserStatus)\b/);
  expect(runtime.schemaSdl.match(/enum Status\b/g)).toHaveLength(1);
  for (const field of [
    'person: Person!',
    'viewer: Person!',
    'status: Status!',
    'update: Status!',
    'history: [Status]!',
    'archived: [Status]!',
    'recent: [Status]!',
  ])
    expect(runtime.schemaSdl).toContain(field);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Aliases],
    resolveResolver: () => new Aliases(),
  });
  expect(
    await execute({ query: '{ history user { status unlimited } viewer { __typename status } }' }),
  ).toEqual({
    data: {
      history: ['OPEN', null],
      user: { status: 'CLOSED', unlimited: true },
      viewer: { __typename: 'Person', status: 'CLOSED' },
    },
  });
  expect(await execute({ query: 'mutation { update }' })).toEqual({ data: { update: 'CLOSED' } });
  expect((await execute({ query: '{user{visible}}' })).errors?.[0]?.path).toEqual([
    'user',
    'visible',
  ]);
});
type Secretive = { id: string; secret: string };
type Draft = { title: string; draft: boolean };
@Resolver()
class Positions {
  @Query() rows(): { x: string }[] {
    return [{ x: 'a' }];
  }
  @Query() counts(): { y: number }[] | null {
    return null;
  }
  @Query() tags(): ('red' | 'blue')[] {
    return ['red'];
  }
  @Query() sizes(): readonly ('s' | 'm')[] {
    return ['s'];
  }
  @Query() user(): Omit<Secretive, 'secret'> {
    return { id: '1' };
  }
  @Query() post(): Readonly<Draft> {
    return { title: 't', draft: false };
  }
  @Query() feed(): { author: Readonly<Secretive>; post: Partial<Draft> } {
    return { author: { id: '1', secret: 's' }, post: {} };
  }
}
it('names anonymous and lib-derived types by their position', async () => {
  const { schemaSdl } = await generate(Positions);
  for (const line of [
    'rows: [QueryRowsPayload!]!',
    'counts: [QueryCountsPayload!]',
    'tags: [QueryTagsPayload!]!',
    'sizes: [QuerySizesPayload!]!',
    'user: QueryUserPayload!',
    'post: QueryPostPayload!',
    'author: QueryFeedPayloadAuthor!',
    'post: QueryFeedPayloadPost!',
  ])
    expect(schemaSdl).toContain(line);
  expect(schemaSdl).not.toMatch(/\b(Array|ReadonlyArray|Omit|Readonly|Partial)\b/);
});

type Shop = { __typename: 'Shop'; name: string };
type Person2 = { __typename: 'Person2'; name: string };
@Resolver()
class Unions {
  @Query() hit(): Shop | Person2 | null {
    return null;
  }
}
@Resolver()
class AnonymousMember {
  @Query() hit(): { __typename: 'A'; a: string } | Person2 {
    return { __typename: 'A', a: '' };
  }
}
it('names an anonymous union by its position and requires named members', async () => {
  const { schemaSdl } = await generate(Unions);
  expect(schemaSdl).toContain('hit: QueryHitPayload\n');
  expect(schemaSdl).toContain('union QueryHitPayload = Person2 | Shop');
  await expect(generate(AnonymousMember)).rejects.toThrow(
    'must be a named object type; declare an alias',
  );
});

type Account = { name: string; email: string };
type Wrapper = { inner: { x: string } };
type Chain = { id: string; next: Pick<Chain, 'id' | 'next'> | null };
@Resolver()
class SharedAnonymous {
  @Query() alpha(): Pick<Account, 'name'> {
    return { name: 'a' };
  }
  @Query() beta(): Pick<Account, 'name'> {
    return { name: 'b' };
  }
  @Query() inner(): Wrapper['inner'] {
    return { x: 'i' };
  }
  @Query() wrapper(): Wrapper {
    return { inner: { x: 'w' } };
  }
  @Query() chain(): Pick<Chain, 'id' | 'next'> {
    return { id: '1', next: { id: '2', next: null } };
  }
}
it('defines an anonymous object at each position, including recursive projections', async () => {
  const { schemaSdl } = await generate(SharedAnonymous);
  for (const line of [
    'alpha: QueryAlphaPayload!',
    'beta: QueryBetaPayload!',
    'inner: QueryInnerPayload!',
    'type Wrapper {\n  inner: WrapperInner!\n}',
    'type QueryChainPayload {\n  id: String!\n  next: QueryChainPayload\n}',
  ])
    expect(schemaSdl).toContain(line);
});

type Stock_Status = 'open' | 'closed';
type StockStatus = 'open' | 'closed';
@Resolver()
class ConflictingNames {
  @Query() first(): StockStatus {
    return 'open';
  }
  @Query() second(): Stock_Status {
    return 'closed';
  }
}
it('rejects distinct aliases with the same GraphQL name even when their values match', async () => {
  await expect(generate(ConflictingNames)).rejects.toThrow(
    'Duplicate GraphQL enum type: StockStatus',
  );
});

type Single = 'only';
type Singles = Single[];
interface Reader {
  id: string;
  __typename: 'Reader';
}
type Book = { id: string; __typename: 'Book' };
type Hit = Reader | Book;
type Shelf = {
  direct: Reader;
  nested: (Reader | Book | null)[];
  single: Single;
  inline: Single[];
  list: Singles;
};
@Resolver()
class Library {
  @Query() shelf(): Shelf {
    const direct: Reader = { id: '1', __typename: 'Reader' };
    return { direct, nested: [direct, null], single: 'only', inline: ['only'], list: ['only'] };
  }
  @Query() hit(): Hit {
    return { id: '2', __typename: 'Reader' };
  }
}
it('uses the resolved interface for union tags and strings for single literals', async () => {
  const runtime = await generate(Library);
  for (const line of [
    'direct: Reader!',
    'union Hit = Book | Reader',
    'union ShelfNested = Book | Reader',
    'single: String!',
    'inline: [String!]!',
    'list: [String!]!',
  ])
    expect(runtime.schemaSdl).toContain(line);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Library],
    resolveResolver: () => new Library(),
  });
  expect(
    await execute({
      query: '{ shelf { nested { __typename } single inline list } hit { __typename } }',
    }),
  ).toEqual({
    data: {
      shelf: {
        nested: [{ __typename: 'Reader' }, null],
        single: 'only',
        inline: ['only'],
        list: ['only'],
      },
      hit: { __typename: 'Reader' },
    },
  });
});

type NullableTag = { id: string; __typename: 'NullableTag' | null };
type UndefinedTag = { id: string; __typename: 'UndefinedTag' | undefined };
@Resolver()
class NullTags {
  @Query() hit(): NullableTag | Book {
    return { id: '1', __typename: null };
  }
}
@Resolver()
class UndefinedTags {
  @Query() hit(): UndefinedTag | Book {
    return { id: '1', __typename: undefined };
  }
}
it.each([NullTags, UndefinedTags])(
  'rejects a union tag that may have no value in %s',
  async (resolver) => {
    await expect(generate(resolver)).rejects.toThrow(/__typename must be the literal/);
  },
);

type Row = { child: { parent: Row | null } };
type Data = { status: Status };
@Resolver()
class NamedFields {
  @Query() root(): {
    projection: Row['child'];
    row: Row;
    direct: Status;
    indirect: Data['status'] | null;
  } {
    const child = { parent: null };
    return { projection: child, row: { child }, direct: 'open', indirect: 'closed' };
  }
}
it('scopes anonymous recursion to its owner and reuses an indexed declaration', async () => {
  const { schemaSdl } = await generate(NamedFields);
  expect(schemaSdl).toContain('projection: QueryRootPayloadProjection!');
  expect(schemaSdl).toContain('child: RowChild!');
  expect(schemaSdl).toContain('indirect: Status\n');
  expect(schemaSdl.match(/enum Status\b/g)).toHaveLength(1);
});

@Resolver()
class ReservedField {
  @Query() data(): { __secret: string } {
    return { __secret: 'hidden' };
  }
}
@Resolver()
class ReservedQuery {
  @Query('__secret') data(): string {
    return 'hidden';
  }
}
@Resolver()
class InvalidMutation {
  @Mutation('bad-name') save(): string {
    return 'invalid';
  }
}
it.each([ReservedField, ReservedQuery, InvalidMutation])(
  'rejects invalid public names on %s',
  async (resolver) => {
    await expect(generate(resolver)).rejects.toThrow(/invalid GraphQL field name/i);
  },
);

type AsyncInput = { total: number; id: string; $pending: readonly Promise<number>[] };
@Resolver()
class AsyncProvider {
  @Query() asyncInput(): ModelRef<AsyncInput> {
    return { id: '1' };
  }
  @ResolveMultiField() async sum(
    row: Pick<AsyncInput, '$pending'>,
  ): Promise<Pick<AsyncInput, 'total'>> {
    return { total: (await Promise.all(row.$pending)).reduce((a, b) => a + b, 0) };
  }
  @ResolveMultiField() load(_row: Pick<AsyncInput, 'id'>): Pick<AsyncInput, '$pending'> {
    return { $pending: [Promise.resolve(1)] };
  }
}
it('lets the consuming resolver handle private promises', async () => {
  const runtime = await generate(AsyncProvider);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [AsyncProvider],
    resolveResolver: () => new AsyncProvider(),
  });
  expect(await execute({ query: '{asyncInput{total}}' })).toEqual({
    data: { asyncInput: { total: 1 } },
  });
});

class Display {
  #name = 'Ada';
  get name() {
    return this.#name;
  }
  private set name(value: string) {
    this.#name = value;
  }
}
@Resolver()
class Displays {
  @Query() display(): Display {
    return new Display();
  }
}
it('exposes a public getter independently of setter visibility', async () => {
  const runtime = await generate(Displays);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Displays],
    resolveResolver: () => new Displays(),
  });
  expect(await execute({ query: '{display{name}}' })).toEqual({
    data: { display: { name: 'Ada' } },
  });
});
