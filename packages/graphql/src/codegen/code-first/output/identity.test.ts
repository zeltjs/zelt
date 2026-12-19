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
const schema = (fields: string): string => {
  const { type, reader } = read(`{ ${fields} }`, declarations);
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
