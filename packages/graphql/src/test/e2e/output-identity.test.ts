import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass } from '../../index';
import { createGraphqlExecutor, Mutation, Query, Resolver } from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const generate = (resolver: GraphqlResolverClass) =>
  generateGraphqlRuntimeForResolvers([resolver], { tsconfig });

type Status = 'open' | 'closed';
type UserStatus = Status;
type History = readonly (UserStatus | null)[];
type AsyncHistory = Promise<History>;
type Person = { status: Status };
type Viewer = Person;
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
}
it('reuses resolved types across operations and nested lists', async () => {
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
  expect(await execute({ query: '{ history viewer { __typename status } }' })).toEqual({
    data: {
      history: ['OPEN', null],
      viewer: { __typename: 'Person', status: 'CLOSED' },
    },
  });
  expect(await execute({ query: 'mutation { update }' })).toEqual({ data: { update: 'CLOSED' } });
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
    'post: QueryPostPayload!',
    'author: QueryFeedPayloadAuthor!',
    'post: QueryFeedPayloadPost!',
  ])
    expect(schemaSdl).toContain(line);
  expect(schemaSdl).not.toMatch(/\b(Array|ReadonlyArray|Readonly|Partial)\b/);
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

type Wrapper = { inner: { x: string } };
@Resolver()
class SharedAnonymous {
  @Query() inner(): Wrapper['inner'] {
    return { x: 'i' };
  }
  @Query() wrapper(): Wrapper {
    return { inner: { x: 'w' } };
  }
}
it('defines an anonymous object at each position', async () => {
  const { schemaSdl } = await generate(SharedAnonymous);
  for (const line of ['inner: QueryInnerPayload!', 'type Wrapper {\n  inner: WrapperInner!\n}'])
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
