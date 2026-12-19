import { expect, it } from 'vitest';
import { read } from '../../../test/fixtures/model-subject';
import { convertOutput, createGraphqlTypeContext, renderGraphqlDefinitions } from './codegen';
import { readOutput } from './main';

const declarations = `
type Base = { id: string };
type Guest = Base;
type Client = Base;
type Dog = { bark: boolean };
type Maybe = Guest | null;
type Box<T> = { data: T };
type Outer<T> = { inner: T };
type GuestBox = Box<Guest>;
type ClientBox = Box<Client>;
type Tree<T> = { id: T; next: Tree<T> | null };
type Status = 'a' | 'b';
type UserStatus = Status;
type Data = { status: UserStatus; guest: Guest };
`;

/** @throws {Error} */
const schema = (fields: string, source = declarations): string => {
  const { type, reader } = read(`{ ${fields} }`, source);
  const ctx = createGraphqlTypeContext();
  const output = readOutput({ type, node: undefined }, reader, ctx.outputTypes);
  if (output.kind === 'rejected') throw new Error(output.reason);
  convertOutput(output.value, ctx, 'Holder');
  return renderGraphqlDefinitions(ctx).join('\n');
};

it.each(['base: Base; x: Guest | Client', 'x: Guest | Client; base: Base'])(
  'keeps a collapsed union distinct from its underlying object in %s',
  (fields) => {
    const sdl = schema(fields);
    expect(sdl).toContain('base: Base!');
    expect(sdl).toContain('type Base {');
    expect(sdl).toContain('x: HolderX!');
    expect(sdl).toContain('union HolderX = Client | Guest');
  },
);

it.each(['a: Box<Client>; b: Box<Guest>', 'b: Box<Guest>; a: Box<Client>'])(
  'rejects a shared name for distinct declared type arguments in %s',
  (fields) => {
    expect(() => schema(fields)).toThrow(/(?:duplicate|conflict).*Box/i);
  },
);

it('reuses an identical specialization and keeps explicitly named specializations separate', () => {
  const sdl = schema('a: Box<Client>; b: Box<Client>; guest: GuestBox; client: ClientBox');
  expect(sdl.match(/type Box\b/g)).toHaveLength(1);
  expect(sdl).toContain('type Box {\n  data: Client!');
  expect(sdl).toContain('type ClientBox {\n  data: Client!');
  expect(sdl).toContain('type GuestBox {\n  data: Guest!');
});

it('closes generic recursion at the original definition', () => {
  const sdl = schema('tree: Tree<string>');
  expect(sdl.match(/type Tree\b/g)).toHaveLength(1);
  expect(sdl).toContain('type Tree {\n  id: String!\n  next: Tree\n}');
});

it('preserves the union members and outer nullability across nullable aliases', () => {
  const sdl = schema('x: Maybe | Dog; y: Dog | Guest | null; z: readonly (Dog | Maybe)[]');
  expect(sdl).toContain('x: HolderX\n');
  expect(sdl).toContain('y: HolderY\n');
  expect(sdl).toContain('z: [HolderZ]!');
  for (const suffix of ['X', 'Y', 'Z'])
    expect(sdl).toContain(`union Holder${suffix} = Dog | Guest`);
});

it('uses the property declaration for indexed enum and object references', () => {
  const sdl = schema(
    "direct: UserStatus; via: Data['status']; list: Data['status'][]; guest: Data['guest'] | null",
  );
  expect(sdl).toContain('direct: UserStatus!');
  expect(sdl).toContain('via: UserStatus!');
  expect(sdl).toContain('list: [UserStatus!]!');
  expect(sdl).toContain('guest: Guest\n');
  expect(sdl.match(/enum UserStatus\b/g)).toHaveLength(1);
});

it('keeps property provenance across generic projection, inheritance and indexing', () => {
  const { type, reader } = read(
    `{
  projected:Pick<Box<Guest>,'data'>;mapped:Readonly<Box<Guest>>;derived:Child;
  indexed:Box<Guest>['data']; choice:Select<Guest>; mix:Guest|Base;
 }`,
    `${declarations}interface Child extends Box<Guest> {} type Select<T>=Box<T>|Dog;`,
  );
  const ctx = createGraphqlTypeContext();
  const output = readOutput({ type, node: undefined }, reader, ctx.outputTypes);
  if (output.kind === 'rejected') throw new Error(output.reason);
  convertOutput(output.value, ctx, 'Holder');
  const sdl = renderGraphqlDefinitions(ctx).join('\n');
  expect(sdl.match(/data: Guest!/g)).toHaveLength(4);
  expect(sdl).toContain('indexed: Guest!');
  expect(sdl).toContain('union HolderMix = Base | Guest');
  expect(sdl).toContain('union Select = Box | Dog');
});

it('distinguishes arguments within nested type references', () => {
  expect(() => schema('a: Box<Guest[]>; b: Box<Client[]>')).toThrow(
    /Duplicate GraphQL object type: Box/,
  );
});
it('does not share an anonymous body across specializations', () => {
  const sdl = schema('a: Pick<Box<Client>, "data">; b: Pick<Box<Guest>, "data">');
  expect(sdl).toContain('type HolderA {\n  data: Client!');
  expect(sdl).toContain('type HolderB {\n  data: Guest!');
});

it('resolves a shared union graph once per declaration', () => {
  const declarations = ['type A={a:string}; type B={b:string}; type U0=A|B; type U1=B|A;'];
  for (let n = 2; n <= 35; n++) declarations.push(`type U${n}=U${n - 1}|U${n - 2};`);
  const { type, reader } = read('{value:U35}', declarations.join('\n'));
  const ctx = createGraphqlTypeContext();
  const result = readOutput({ type, node: undefined }, reader, ctx.outputTypes);
  if (result.kind === 'rejected') throw new Error(result.reason);
  convertOutput(result.value, ctx, 'Holder');
  expect(renderGraphqlDefinitions(ctx)).toContain('union U35 = A | B');
});

it('uses the same declaration when indexing is inside a specialization', () => {
  expect(() => schema("a: Box<Data['guest']>; b: Box<Client>")).toThrow(
    /Duplicate GraphQL object type: Box/,
  );
  const sdl = schema("a: Box<Data['guest']>; b: Box<Guest>");
  expect(sdl.match(/type Box\b/g)).toHaveLength(1);
});
it('peels all nullish layers without renaming their value', () => {
  const sdl = schema('a: Maybe; b: Maybe | undefined; c?: (Maybe | undefined) | null');
  for (const field of ['a', 'b', 'c']) expect(sdl).toContain(`  ${field}: Guest\n`);
});

it('preserves distinct generic arguments inside another specialization', () => {
  expect(() => schema('a: Outer<Box<Client>>; b: Outer<Box<Guest>>')).toThrow(
    /Duplicate GraphQL object type: Outer/,
  );
});

const generics = `
interface Base { id: string }
type Guest = Base;
type Pair<A, B> = { first: A; second: B };
type Box<T> = { data: T };
interface Child extends Box<Guest> {}
`;

it.each([
  ['Pair', 'a: Pair<Guest, Base>; b: Pair<Base, Guest>'],
  ['Pair', 'b: Pair<Base, Guest>; a: Pair<Guest, Base>'],
  ['Box', 'a: Box<Pair<Guest, Base>>; b: Box<Pair<Base, Guest>>'],
  ['Box', 'b: Box<Pair<Base, Guest>>; a: Box<Pair<Guest, Base>>'],
])('rejects conflicting %s specializations regardless of field order in %s', (name, fields) => {
  expect(() => schema(fields, generics)).toThrow(`Duplicate GraphQL object type: ${name}`);
});

it('reuses a repeated specialization without losing the position of the alias', () => {
  const sdl = schema('a: Pair<Base, Guest>; b: Pair<Base, Guest>', generics);
  expect(sdl.match(/type Pair\b/g)).toHaveLength(1);
  expect(sdl).toContain('type Pair {\n  first: Base!\n  second: Guest!\n}');
});

it('preserves the declared property type through composed projections', () => {
  const sdl = schema(
    `
    picked: Pick<Readonly<Box<Guest>>, 'data'>;
    partial: Readonly<Partial<Box<Guest>>>;
    inherited: Pick<Child, 'data'>;
    indexed: Readonly<Pick<Box<Guest>, 'data'>>['data'];
  `,
    generics,
  );
  expect(sdl).toContain('type HolderPicked {\n  data: Guest!');
  expect(sdl).toContain('type HolderPartial {\n  data: Guest\n');
  expect(sdl).toContain('type HolderInherited {\n  data: Guest!');
  expect(sdl).toContain('indexed: Guest!');
});

it('uses the same argument positions when defaults are omitted or explicit', () => {
  const sdl = schema(
    'a:Defaults<Guest>; b:Defaults<Guest,Base,Guest>',
    `${generics}type Defaults<A,B=Base,C=A>={first:A;second:B;third:C};`,
  );
  expect(sdl.match(/type Defaults\b/g)).toHaveLength(1);
  expect(sdl).toContain('first: Guest!\n  second: Base!\n  third: Guest!');
});
it('preserves arguments through a multi-level inherited and mapped projection', () => {
  const sdl = schema(
    "a: Readonly<Pick<Partial<Derived>,'data'>>; b:Derived['data']",
    `${generics}interface Parent<T> extends Box<T> {} interface Derived extends Parent<Guest> {}`,
  );
  expect(sdl).toContain('data: Guest\n');
  expect(sdl).toContain('b: Guest!');
});
