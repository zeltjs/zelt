import { expect, it } from 'vitest';
import { read } from '../../../test/fixtures/model-subject';
import { convertOutput, createGraphqlTypeContext, renderGraphqlDefinitions } from './codegen';
import { readOutput } from './main';

const declarations = `
interface Base { id: string }
type Guest = Base;
type Client = Base;
type Dog = { bark: boolean };
type Maybe = Guest | null;
type Box<T> = { data: T };
type Pair<A,B> = {first:A;second:B};
type GuestBox = Box<Guest>;
type ClientBox = Box<Client>;
interface Visitor extends Base {}
interface Subscriber extends Base {}
type Tree<T> = { id: T; next: Tree<T> | null };
type Status = 'a' | 'b';
type UserStatus = Status;
type Data = { status: UserStatus; guest: Guest };
`;

/** @throws {Error} */
const schema = (fields: string, source = declarations): string => {
  const { type, reader } = read(`{ ${fields} }`, source);
  const ctx = createGraphqlTypeContext();
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') throw new Error(output.reason);
  convertOutput(output.value, ctx, 'Holder');
  return renderGraphqlDefinitions(ctx).join('\n');
};

it.each(['base: Base; x: Guest | Client', 'x: Client | Guest; base: Base'])(
  'uses one resolved object regardless of field order in %s',
  (fields) => {
    const sdl = schema(fields);
    expect(sdl).toContain('base: Base!');
    expect(sdl).toContain('x: Base!');
    expect(sdl.match(/type Base\b/g)).toHaveLength(1);
    expect(sdl).not.toMatch(/union|Guest|Client/);
  },
);

it.each([
  'a: Pair<Guest, Base>; b: Pair<Base, Guest>',
  'b: Pair<Base, Guest>; a: Pair<Guest, Base>',
])('reuses the same resolved specialization in %s', (fields) => {
  const sdl = schema(fields);
  expect(sdl.match(/type Pair\b/g)).toHaveLength(1);
  expect(sdl).toContain('type Pair {\n  first: Base!\n  second: Base!\n}');
});

it.each(['a: Box<Subscriber>; b: Box<Visitor>', 'b: Box<Visitor>; a: Box<Subscriber>'])(
  'rejects a shared GraphQL name for distinct specializations in %s',
  (fields) => {
    expect(() => schema(fields)).toThrow(/Duplicate GraphQL object type: Box/);
  },
);

it('keeps names retained by TypeScript for explicit specializations', () => {
  const sdl = schema('guest: GuestBox; client: ClientBox');
  expect(sdl).toContain('type ClientBox {\n  data: Base!');
  expect(sdl).toContain('type GuestBox {\n  data: Base!');
});

it('closes generic recursion at the original definition', () => {
  const sdl = schema('tree: Tree<Guest>');
  expect(sdl.match(/type Tree\b/g)).toHaveLength(1);
  expect(sdl).toContain('type Tree {\n  id: Base!\n  next: Tree\n}');
});

it('uses resolved members and outer nullability across nullable aliases', () => {
  const sdl = schema('x: Maybe | Dog; y: Dog | Guest | null; z: readonly (Dog | Maybe)[]');
  expect(sdl).toContain('x: HolderX\n');
  expect(sdl).toContain('y: HolderY\n');
  expect(sdl).toContain('z: [HolderZ]!');
  for (const suffix of ['X', 'Y', 'Z']) expect(sdl).toContain(`union Holder${suffix} = Base | Dog`);
});

it('uses the same result through indexed, mapped, conditional and intersection types', () => {
  const sdl = schema(
    `
  direct:Guest;
  via:Data['guest'];
  status:Data['status'];
  index:Get<Data,'guest'>;
  conditional:Extract<Guest|Client, Guest>;
  mapped:Pick<Readonly<Box<Guest>>,'data'>;
  intersection:Box<Guest> & {extra:number};
  inherited:Child;
  projected:Pick<Box<Visitor>,'data'>;
 `,
    `${declarations}
 type Get<T,K extends keyof T>=T[K];
 interface Child extends Box<Guest>{}
 `,
  );
  for (const field of ['direct', 'via', 'index', 'conditional'])
    expect(sdl).toContain(`  ${field}: Base!`);
  expect(sdl).toContain('status: Status!');
  expect(sdl.match(/data: Base!/g)).toHaveLength(3);
  expect(sdl).toContain('data: Visitor!');
  expect(sdl).not.toMatch(/Guest|Client|UserStatus/);
});

it('retains separate nullable enum names even if their non-null members coincide', () => {
  const sdl = schema(
    'x:X; y:Y; z:Status|null;',
    `${declarations}type X='a'|'b'|null; type Y='a'|'b'|null;`,
  );
  for (const name of ['X', 'Y', 'Status']) expect(sdl).toContain(`enum ${name} {`);
  expect(sdl).toContain('z: Status\n');
});

it.each(['value: Base; ref: ModelRef<Base>', 'ref: ModelRef<Base>; value: Base'])(
  'rejects a name shared by a plain output and a model in %s',
  (fields) => {
    expect(() => schema(fields)).toThrow('GraphQL type name conflict: Base');
  },
);

it('rejects two nested model references to different declarations with the same name', () => {
  const source = `
    namespace First { export interface Member { id: string } }
    namespace Second { export interface Member { id: string } }
  `;
  expect(() =>
    schema('a: ModelRef<First.Member>; b: { row: ModelRef<Second.Member> }', source),
  ).toThrow('another model type is already named Member');
});
