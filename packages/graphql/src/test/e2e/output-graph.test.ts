import { expect, it } from 'vitest';
import { generateGraphqlRuntimeForResolvers } from '../../codegen/codegen';
import type { GraphqlResolverClass, ModelRef } from '../../index';
import {
  createGraphqlExecutor,
  IsTypeOf,
  Mutation,
  Query,
  ResolveMultiField,
  Resolver,
} from '../../index';
import { tsconfig } from '../fixtures/tsconfig';

const generate = (resolver: GraphqlResolverClass) =>
  generateGraphqlRuntimeForResolvers([resolver], { tsconfig });
type Category = { name: string; children: readonly Category[] };
type Address = { city: string };
type Customer = { home: Address; office: Address };
@Resolver()
class Graph {
  @Query() category(): Category {
    return { name: 'root', children: [{ name: 'leaf', children: [] }] };
  }
  @Query() customer(): Customer {
    return { home: { city: 'Paris' }, office: { city: 'Tokyo' } };
  }
  @Query('status') read(): { ok: boolean } {
    return { ok: true };
  }
  @Mutation('status') write(): { ok: boolean } {
    return { ok: false };
  }
}
it('reuses declarations and scopes anonymous results to the operation', async () => {
  const runtime = await generate(Graph);
  expect(runtime.schemaSdl.match(/type Address\b/g)).toHaveLength(1);
  expect(runtime.schemaSdl).toContain('home: Address!');
  expect(runtime.schemaSdl).toContain('office: Address!');
  expect(runtime.schemaSdl).toContain('children: [Category!]!');
  expect(runtime.schemaSdl).toContain('status: QueryStatusPayload!');
  expect(runtime.schemaSdl).toContain('status: MutationStatusPayload!');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Graph],
    resolveResolver: () => new Graph(),
  });
  expect(await execute({ query: '{category{children{name}} customer{office{city}}}' })).toEqual({
    data: { category: { children: [{ name: 'leaf' }] }, customer: { office: { city: 'Tokyo' } } },
  });
});

type widget = { id: string; status: 'inProgress' | 'done' };
type Status = 'active' | null;
type Payload = { status: Status };
@Resolver()
class Widgets {
  @Query() widget(): widget {
    return { id: '1', status: 'inProgress' };
  }
  @Query() payload(): Payload {
    return { status: 'active' };
  }
}
it('translates an enum and returns a nullable single literal as a string', async () => {
  const runtime = await generate(Widgets);
  expect(runtime.schemaSdl).toContain('status: String\n');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Widgets],
    resolveResolver: () => new Widgets(),
  });
  expect(await execute({ query: '{widget{status} payload{status}}' })).toEqual({
    data: { widget: { status: 'IN_PROGRESS' }, payload: { status: 'active' } },
  });
});
type Cat = { id: string } & { lives: number };
type Dog = { __typename: 'Dog'; id: string };
type Pet = Cat | Dog;
@Resolver()
class Pets {
  @Query() pet(): Pet {
    return { id: 'c', lives: 9 };
  }
  @IsTypeOf<Cat>() isCat(value: unknown): boolean {
    return value !== null && typeof value === 'object' && 'lives' in value;
  }
}
it('binds the actual intersection member to its check', async () => {
  const runtime = await generate(Pets);
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Pets],
    resolveResolver: () => new Pets(),
  });
  expect(await execute({ query: '{pet{__typename ...on Cat{lives}}}' })).toEqual({
    data: { pet: { __typename: 'Cat', lives: 9 } },
  });
});
type OptionalTag = { __typename?: 'OptionalTag'; id: string };
type OptionalResult = OptionalTag | Dog;
@Resolver()
class OptionalTags {
  @Query() sample(): OptionalResult {
    return { id: '1' };
  }
  @IsTypeOf<OptionalTag>() check(value: unknown): boolean {
    return Boolean(value);
  }
}
type Empty = { __typename: 'Empty' };
type Bad = Empty | Dog;
@Resolver()
class EmptyOutput {
  @Query() empty(): Bad {
    return { __typename: 'Empty' };
  }
}
@Resolver()
class EnumCollision {
  @Query() result(): 'in-progress' | 'in_progress' {
    return 'in-progress';
  }
}
it.each([
  [OptionalTags, 'OptionalTag.__typename'],
  [EmptyOutput, 'Empty requires at least one public field'],
  [EnumCollision, 'IN_PROGRESS'],
] as const)('rejects invalid schema declarations for %s', async (cls, message) => {
  await expect(generate(cls)).rejects.toThrow(message);
});

class Profile {
  constructor(
    readonly id: string,
    private token: string,
    protected salt: string,
  ) {}
  #check() {
    return this.token !== this.salt;
  }
  get #secret() {
    return this.#check();
  }
  get valid() {
    return this.#secret;
  }
  set nickname(value: string) {
    this.token = value;
  }
  greet(): string {
    return `hello ${this.id}`;
  }
}
@Resolver()
class Profiles {
  @Query() profile(): Profile {
    return new Profile('1', 'key', 'salt');
  }
  @Query() view(): Readonly<Profile> {
    return this.profile();
  }
  @Query() selected(): Pick<Profile, 'id' | 'valid' | 'nickname'> {
    return this.profile();
  }
}
it('exposes public properties and getters, not methods, setters or hidden members', async () => {
  const runtime = await generate(Profiles);
  expect(runtime.schemaSdl).toContain('type Profile {\n  id: String!\n  valid: Boolean!\n}');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Profiles],
    resolveResolver: () => new Profiles(),
  });
  expect(await execute({ query: '{profile{id valid}}' })).toEqual({
    data: { profile: { id: '1', valid: true } },
  });
  const projected = await execute({ query: '{view{id valid} selected{id valid}}' });
  expect(projected).toEqual({
    data: { view: { id: '1', valid: true }, selected: { id: '1', valid: true } },
  });
  expect(runtime.schemaSdl).not.toMatch(/\b(?:nickname|greet):/);
  const denied = await execute({ query: '{profile{token salt}}' });
  expect(denied.errors?.map((e) => e.message)).toEqual([
    expect.stringContaining('Cannot query field "token"'),
    expect.stringContaining('Cannot query field "salt"'),
  ]);
});

it('requires output codecs only when a scalar occurs in a field result', async () => {
  const options = { resolvers: [Profiles], resolveResolver: () => new Profiles() };
  const bindings = { Query: { profile: { resolver: 'Profiles', method: 'profile' } } };
  const schemaSdl =
    'scalar Filter type Profile { id:String! } type Query { profile(filter:Filter):Profile! }';
  const execute = createGraphqlExecutor({ ...options, runtime: { schemaSdl, bindings } });
  expect(await execute({ query: '{profile{id}}' })).toEqual({ data: { profile: { id: '1' } } });
  expect(() =>
    createGraphqlExecutor({
      ...options,
      runtime: { schemaSdl: schemaSdl.replace('id:String!', 'id:[Filter!]!'), bindings },
    }),
  ).toThrow('Filter has no codec');
});

type Row = { id: string; next: Pick<Row, 'id' | 'next'> | null };
@Resolver()
class Rows {
  @Query() row(): Row {
    return { id: '1', next: { id: '2', next: null } };
  }
}
it('reuses the assigned name when an anonymous projection references itself', async () => {
  const runtime = await generate(Rows);
  expect(runtime.schemaSdl).toContain('type RowNext {');
  expect(runtime.schemaSdl).not.toContain('RowNextNext');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Rows],
    resolveResolver: () => new Rows(),
  });
  expect(await execute({ query: '{row{next{id next{id}}}}' })).toEqual({
    data: { row: { next: { id: '2', next: null } } },
  });
});

type Page<T> = { items: T[] };
type CustomerPage = Page<Customer>;
type AddressPage = Page<Address>;
@Resolver()
class Pages {
  @Query() customers(): CustomerPage {
    return { items: [] };
  }
  @Query() addresses(): AddressPage {
    return { items: [] };
  }
}
it('uses explicit names to distinguish generic specializations', async () => {
  const runtime = await generate(Pages);
  expect(runtime.schemaSdl).toContain('customers: CustomerPage!');
  expect(runtime.schemaSdl).toContain('addresses: AddressPage!');
});

type Invoice = { id: string; $amount: number; total: number };
@Resolver()
class Invoices {
  @Query() invoice(): ModelRef<Invoice> {
    return { id: '1' };
  }
  @ResolveMultiField()
  data(_invoice: Pick<Invoice, 'id'>): Pick<Invoice, '$amount'> {
    // @ts-expect-error An untyped provider can violate its declared return type.
    return { $amount: '5' };
  }
  @ResolveMultiField()
  sum(row: Pick<Invoice, '$amount'>): Pick<Invoice, 'total'> {
    return { total: row.$amount * 2 };
  }
}
it('passes private inputs to the dependent resolver unchanged', async () => {
  const runtime = await generate(Invoices);
  expect(runtime.schemaSdl).not.toContain('$amount');
  const execute = createGraphqlExecutor({
    runtime,
    resolvers: [Invoices],
    resolveResolver: () => new Invoices(),
  });
  const result = await execute({ query: '{invoice{total}}' });
  expect(result.data).toEqual({ invoice: { total: 10 } });
});
