import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import {
  IsTypeOf as Check,
  createGraphqlExecutor,
  Mutation,
  Query,
  Relation,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { parseGraphqlPrebuiltEntry } from '../../runtime/prebuilt/main';
import { tsconfig } from '../fixtures/tsconfig';

const generate = (...resolvers: GraphqlResolverClass[]) =>
  generateGraphqlRuntimeForResolvers(resolvers, { tsconfig });
class Person {
  constructor(readonly id: string) {}
}
class Product {
  constructor(readonly id: string) {}
}
type Hit = Person | Product;
class Base {
  @Check<Person>()
  matchesPerson(value: unknown): boolean {
    return value instanceof Person;
  }
}
@Resolver()
class Checks extends Base {
  @Check<Product>()
  async matchesProduct(value: unknown): Promise<boolean> {
    return value instanceof Product;
  }
}
@Resolver()
class Search {
  @Query()
  async search(): Promise<Hit[]> {
    return [new Product('p'), new Person('u')];
  }
  @Query()
  person(): Person {
    return { id: 'plain' };
  }
}
it('dispatches identical object shapes using inherited and async checks through a prebuilt', async () => {
  const resolvers = [Search, Checks];
  const generated = await generate(...resolvers);
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime: generated, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('missing prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers,
    resolveResolver: (r) => new r(),
  });
  expect(
    await execute({ query: '{search{__typename ...on Person{id} ...on Product{id}}}' }),
  ).toEqual({
    data: {
      search: [
        { __typename: 'Product', id: 'p' },
        { __typename: 'Person', id: 'u' },
      ],
    },
  });
});
it('runs a type check only to tell union members apart', async () => {
  const resolvers = [Search, Checks];
  const execute = createGraphqlExecutor({
    runtime: await generate(...resolvers),
    resolvers,
    resolveResolver: (r) => new r(),
  });
  expect(await execute({ query: '{person{id}}' })).toEqual({ data: { person: { id: 'plain' } } });
});
@Resolver()
class MoreChecks {
  @Check<Person>()
  again(value: unknown): boolean {
    return value instanceof Person;
  }
}
it('rejects missing or duplicate type checks', async () => {
  await expect(generate(Search)).rejects.toThrow(/needs __typename or @IsTypeOf/);
  await expect(generate(Search, Checks, MoreChecks)).rejects.toThrow(
    /Duplicate @IsTypeOf for Person/,
  );
});

type Left = { __typename: 'Left'; a: string; note?: string };
type Right = { __typename: 'Right'; b: string };
type Choice = Left | Right;
type Status = 'open' | 'closed' | null;
type Row = { id: string; choice: Choice; status: Status };
@Resolver()
class Rows {
  @Query() row(): ModelRef<Row> {
    return { id: 'r' };
  }
  @ResolveMultiField() values(_row: Pick<Row, 'id'>): Pick<Row, 'choice' | 'status'> {
    return { choice: { __typename: 'Left', a: 'ok' }, status: 'open' };
  }
}
it('uses explicit tags with omitted optional fields and retains nullable enum aliases', async () => {
  const runtime = await generate(Rows);
  expect(runtime.schemaSdl).toContain('status: Status\n');
  expect(runtime.schemaSdl).not.toContain('__typename');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Rows],
    resolveResolver: () => new Rows(),
  });
  expect(await execute({ query: '{row{status choice{__typename ...on Left{a note}}}}' })).toEqual({
    data: { row: { status: 'OPEN', choice: { __typename: 'Left', a: 'ok', note: null } } },
  });
});

type Left_Thing = { a: string };
type LeftThing = { b: string };
type Collision = Left_Thing | LeftThing;
@Resolver()
class Clash {
  @Query() clash(): Collision {
    return { a: 'ok' };
  }
}
type Refs = ModelRef<Person> | ModelRef<Product>;
@Resolver()
class RefSearch {
  @Query() refs(): Refs[] {
    return [];
  }
}
type Broken = { id: string; text: Promise<string> };
@Resolver()
class BrokenModel {
  @ResolveMultiField() load(_r: Pick<Broken, 'id'>): Pick<Broken, 'text'> {
    return { text: Promise.resolve('x') };
  }
}
@Resolver()
class BrokenList {
  @Query() texts(): Promise<string>[] {
    return [];
  }
}
@Resolver()
class OverloadedMutation {
  change(): string;
  change(flag: true): number;
  @Mutation() change(flag?: true): string | number {
    return flag ? 1 : 'a';
  }
}
@Resolver()
class OverloadedProvider {
  load(parent: Pick<Row, 'id'>): Pick<Row, 'status'>;
  @ResolveMultiField() load(_parent: Pick<Row, 'id'>): Pick<Row, 'status'> {
    return { status: null };
  }
}
@Resolver()
class OverloadedRelation {
  next(parent: Pick<Row, 'id'>): ModelRef<Row>;
  @Relation() next(parent: Pick<Row, 'id'>): ModelRef<Row> {
    return parent;
  }
}
it.each([
  [Clash, 'Duplicate GraphQL object type: LeftThing'],
  [RefSearch, 'unions containing ModelRef'],
  [BrokenModel, 'Promise is only allowed'],
  [BrokenList, 'Promise is only allowed'],
  [OverloadedMutation, 'overloaded @Mutation'],
  [OverloadedProvider, 'overloaded @ResolveMultiField'],
  [OverloadedRelation, 'overloaded @Relation'],
] as const)('rejects %s at generation', async (resolver, reason) => {
  await expect(generate(resolver)).rejects.toThrow(reason);
});

@Resolver()
class BadInput {
  @Check<Person>()
  invalid(value: Person): boolean {
    return value instanceof Person;
  }
}
@Resolver()
class BadResult {
  @Check<Person>()
  invalid(value: unknown): string {
    return String(value);
  }
}
class GenericChecks<T extends object> {
  @Check<T>()
  invalid(value: unknown): boolean {
    return Boolean(value);
  }
}
@Resolver()
class Unresolved extends GenericChecks<Person> {}
@Resolver()
class OverloadedCheck {
  invalid(value: unknown): boolean;
  @Check<Person>()
  invalid(value: unknown): boolean {
    return value instanceof Person;
  }
}
type Incorrect = { __typename: 'Another'; id: string };
type BadUnion = Incorrect | Right;
@Resolver()
class BadTag {
  @Query() result(): BadUnion {
    return { __typename: 'Another', id: 'id' };
  }
}
it.each([
  [BadInput, 'one unknown parameter'],
  [BadResult, 'must return boolean'],
  [Unresolved, 'concrete named object type'],
  [OverloadedCheck, 'overloaded @IsTypeOf'],
  [BadTag, 'Incorrect.__typename'],
] as const)('rejects invalid discriminator %s', async (resolver, reason) => {
  await expect(generate(resolver)).rejects.toThrow(reason);
});

@Resolver()
class NoMatch {
  @Query()
  result(): Hit {
    return { id: 'not an instance' };
  }
}
it('does not fall back to a property match if no check succeeds', async () => {
  const resolvers = [Checks, NoMatch];
  const runtime = await generate(...resolvers);
  const execute = createGraphqlExecutor({ runtime, resolvers, resolveResolver: (r) => new r() });
  const result = await execute({ query: '{result{__typename}}' });
  expect(result.errors?.[0]?.path).toEqual(['result']);
  expect(result.data).toBeNull();
});

interface Customer {
  readonly id: string;
}
interface Guest {
  readonly id: string;
}
@Resolver()
class PublicNames {
  @Query() customer(): Customer | Right {
    return new Person('c');
  }
  @Query() guest(): Guest | Right {
    return new Person('g');
  }
  @Check<Customer>() customerCheck(value: unknown): boolean {
    return value instanceof Person && value.id === 'c';
  }
  @Check<Guest>() guestCheck(value: unknown): boolean {
    return value instanceof Person && value.id === 'g';
  }
}
it('binds checks to distinct interfaces with the same properties', async () => {
  const resolvers = [PublicNames];
  const execute = createGraphqlExecutor({
    runtime: await generate(...resolvers),
    resolvers,
    resolveResolver: () => new PublicNames(),
  });
  expect(await execute({ query: '{ customer { __typename } guest { __typename } }' })).toEqual({
    data: { customer: { __typename: 'Customer' }, guest: { __typename: 'Guest' } },
  });
});

type Visitor = Person;
type Subscriber = Person;
type Audience = Visitor | Subscriber;
@Resolver()
class AudienceResolver {
  @Query() audience(): Audience {
    return new Person('a');
  }
}
it('exposes a union collapsed by TypeScript as one object without runtime checks', async () => {
  const resolvers = [AudienceResolver];
  const runtime = await generate(...resolvers);
  expect(runtime.schemaSdl).toContain('audience: Person!');
  expect(runtime.schemaSdl).not.toMatch(/\b(?:union|Audience|Visitor|Subscriber)\b/);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new AudienceResolver(),
  });
  expect(await execute({ query: '{ audience { __typename id } }' })).toEqual({
    data: { audience: { __typename: 'Person', id: 'a' } },
  });
});

type List<T> = readonly T[];
type Page<T> = { nodes: List<T> };
type One = 'only';
type Members = Customer | Guest;
type SearchResults = {
  same: Customer | Guest | Right;
  rev: Right | Guest | Customer;
  pair: Members;
  customers: List<Customer>;
  guests: List<Guest>;
  page: Page<Guest>;
  one: List<One>;
};
@Resolver()
class Directory extends PublicNames {
  @Query() directory(): SearchResults {
    const c = new Person('c');
    const g = new Person('g');
    return {
      same: c,
      rev: g,
      pair: g,
      customers: [c],
      guests: [g],
      page: { nodes: [g] },
      one: ['only'],
    };
  }
}
it('uses resolved interfaces across unions and generic arguments', async () => {
  const resolvers = [Directory];
  const runtime = await generate(...resolvers);
  for (const field of [
    'union SearchResultsSame = Customer | Guest | Right',
    'union SearchResultsRev = Customer | Guest | Right',
    'union Members = Customer | Guest',
    'customers: [Customer!]!',
    'guests: [Guest!]!',
    'nodes: [Guest!]!',
    'one: [String!]!',
  ])
    expect(runtime.schemaSdl).toContain(field);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers,
    resolveResolver: () => new Directory(),
  });
  expect(
    await execute({ query: '{directory{same{__typename} rev{__typename} pair{__typename} one}}' }),
  ).toEqual({
    data: {
      directory: {
        same: { __typename: 'Customer' },
        rev: { __typename: 'Guest' },
        pair: { __typename: 'Guest' },
        one: ['only'],
      },
    },
  });
});

@Resolver()
class WrongOwner {
  @Query() customer(): Customer | Right {
    return new Person('c');
  }
  @Check<Guest>() guest(value: unknown): boolean {
    return value instanceof Person;
  }
}
it('rejects a check for an interface outside the union', async () => {
  await expect(generate(WrongOwner)).rejects.toThrow(/WrongOwner.guest.*union member/);
});

type Flag = 'on' | 'off';
type State = Flag | 'unknown';
type Expanded = Members | Right;
@Resolver()
class ExpandedDirectory extends PublicNames {
  @Query() result(): Expanded {
    return new Person('g');
  }
  @Query() state(): State {
    return 'unknown';
  }
}
it('composes union declarations without nesting unions in the SDL', async () => {
  const { schemaSdl } = await generate(ExpandedDirectory);
  expect(schemaSdl).toContain('union Expanded = Customer | Guest | Right');
  expect(schemaSdl).toMatch(/enum State \{[^}]*UNKNOWN/);
});
type Foo_ = { __typename: 'Foo'; id: string };
type Foo = Foo_ | Right;
@Resolver()
class SelfCollision {
  @Query() foo(): Foo {
    return { __typename: 'Foo', id: 'x' };
  }
}
it('reserves the union name before registering its members', async () => {
  await expect(generate(SelfCollision)).rejects.toThrow(/type name conflict: Foo/);
});

it('rejects incomplete and unrelated union checks before any query runs', async () => {
  const resolvers = [Search, Checks];
  const generated = await generate(...resolvers);
  const checks = { ...generated.typeChecks };
  const create = () =>
    createGraphqlExecutor({
      runtime: { ...generated, typeChecks: checks },
      resolvers,
      resolveResolver: (r) => new r(),
    });
  checks['Query'] = 'typename';
  expect(create).toThrow('Unexpected GraphQL union check for Query');
  delete checks['Query'];
  delete checks['Person'];
  expect(create).toThrow('Missing GraphQL union check for Person');
});

class EventData {
  readonly name = 'ready';
  // biome-ignore lint/suspicious/noThenProperty: A GraphQL data field can be named then.
  get then(): string {
    throw new Error('only when selected');
  }
}
type EventResult = EventData | Product;
type Feed = { id: string; event: EventData };
@Resolver()
class Events {
  @Query() event(): EventData {
    return new EventData();
  }
  @Query() events(): EventResult[] {
    return [new EventData()];
  }
  @Query() feed(): ModelRef<Feed> {
    return { id: '1' };
  }
  @ResolveMultiField() load(_row: Pick<Feed, 'id'>): Pick<Feed, 'event'> {
    return { event: new EventData() };
  }
  @Check<EventData>() isEvent(value: unknown) {
    return value instanceof EventData;
  }
  @Check<Product>() isProduct(value: unknown) {
    return value instanceof Product;
  }
}

it('reads then as a selected data field across plain, union and model outputs', async () => {
  const runtime = await generate(Events);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Events],
    resolveResolver: () => new Events(),
  });
  const event = { name: 'ready' };
  expect(
    await execute({ query: '{event{name} events{... on EventData{name}} feed{event{name}}}' }),
  ).toEqual({ data: { event, events: [event], feed: { event } } });
  const result = await execute({ query: '{event{then}}' });
  expect(result.errors?.[0]?.path).toEqual(['event', 'then']);
});

type Note = { __typename: 'Note'; label: string };
type Card = { __typename: 'Card'; id: string };
type Item = Note | Card;
const note = () =>
  Object.assign(
    () => {
      throw new Error('unexpected call');
    },
    { __typename: 'Note' as const, label: 'ok' },
  );
@Resolver()
class Notes {
  @Query() item(): Item {
    return note();
  }
  @Query() nested(): { note: Note } {
    return { note: note() };
  }
}
it('reads callable data without invoking it in nested objects and tagged unions', async () => {
  const runtime = await generate(Notes);
  const entry = parseGraphqlPrebuiltEntry(
    JSON.parse(JSON.stringify({ runtime, resolversHash: 'test' })),
  );
  if (!entry) throw new Error('invalid prebuilt');
  const execute = createGraphqlExecutor({
    runtime: entry.runtime,
    resolvers: [Notes],
    resolveResolver: () => new Notes(),
  });
  expect(await execute({ query: '{item{... on Note{label}} nested{note{label}}}' })).toEqual({
    data: { item: { label: 'ok' }, nested: { note: { label: 'ok' } } },
  });
});

@Resolver()
class OverlappingChecks {
  @Query() result(): Hit {
    return new Product('p');
  }
  @Check<Person>() matchesPerson(_value: unknown): boolean {
    return true;
  }
  @Check<Product>() matchesProduct(_value: unknown): boolean {
    return true;
  }
}
it('uses the first matching member in SDL order for an untagged union', async () => {
  const runtime = await generate(OverlappingChecks);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [OverlappingChecks],
    resolveResolver: () => new OverlappingChecks(),
  });
  expect(await execute({ query: '{result{__typename}}' })).toEqual({
    data: { result: { __typename: 'Person' } },
  });
});

type apple = { __typename: 'Apple'; name: string };
type Zebra = { __typename: 'Zebra'; id: string };
type ChoiceByName = apple | Zebra;
@Resolver()
class OrderedChoices {
  @Query() choice(): ChoiceByName {
    return { __typename: 'Apple', name: 'fruit' };
  }
}
it('orders union members by their public GraphQL names', async () => {
  const runtime = await generate(OrderedChoices);
  expect(runtime.schemaSdl).toContain('union ChoiceByName = Apple | Zebra');
});
