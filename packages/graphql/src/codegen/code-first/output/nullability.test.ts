import { describe, expect, it } from 'vitest';
import { read } from '../../../test/fixtures/model-subject';
import { convertOutput, createGraphqlTypeContext, renderGraphqlDefinitions } from './codegen';
import { readOutput } from './main';

const DECLARATIONS = `
type Single = 'only';
type Pair = 'a' | 'b';
type Obj = { v: string };
type Cat = { __typename: 'Cat'; lives: number };
type Dog = { __typename: 'Dog'; barks: boolean };
type Pet = Cat | Dog;
type Tree = { name: string; children: Tree[] };
declare const brand: unique symbol;
type Flag = boolean & { readonly [brand]: 'Flag' };
type Level = ('low' | 'high') & { readonly [brand]: 'Level' };
`;

/** @throws {Error} */
const definitionsOf = (holder: string): readonly string[] => {
  const { type, reader } = read(holder, DECLARATIONS);
  const ctx = createGraphqlTypeContext();
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') throw new Error(output.reason);
  convertOutput(output.value, ctx, 'Holder');
  return renderGraphqlDefinitions(ctx);
};

describe('nullability never decides the base type', () => {
  it.each([
    ['string', 'String'],
    ['number', 'Float'],
    ['boolean', 'Boolean'],
    ["'only'", 'String'],
    ['42', 'Float'],
    ['true', 'Boolean'],
    ['Single', 'String'],
    ['ID', 'ID'],
    ['ModelRef<Thing>', 'Thing'],
    ['readonly (ModelRef<Thing> | null)[]', '[Thing]'],
    ['Pair', 'Pair'],
    ["'c' | 'd'", 'HolderX'],
    ['Obj', 'Obj'],
    ['{ v: string }', 'HolderX'],
    ["Pick<Obj, 'v'>", 'HolderX'],
    ['Obj[]', '[Obj!]'],
    ['(Obj | null)[]', '[Obj]'],
    ['Pet', 'Pet'],
    ['Tree', 'Tree'],
    ['Flag', 'Boolean'],
    ['Level', 'Level'],
    [`\`id_\${string}\``, 'String'],
    ['Uppercase<string>', 'String'],
  ])('%s is %s with or without null and undefined', (form, base) => {
    const fields = definitionsOf(
      `{ required: ${form}; nullable: ${form} | null; optional?: ${form}; missing: ${form} | undefined }`,
    ).find((d) => d.startsWith('type Holder '));
    for (const key of ['required', 'nullable', 'optional', 'missing']) {
      const name = base.replace('HolderX', `Holder${key.charAt(0).toUpperCase()}${key.slice(1)}`);
      expect(fields).toContain(`  ${key}: ${name}${key === 'required' ? '!' : ''}\n`);
    }
  });
});

it('rejects a tuple with its own diagnostic', () => {
  const { type, reader } = read('[string, number]');
  expect(readOutput(type, reader, createGraphqlTypeContext().outputTypes)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('is not supported; use an array or an object'),
  });
});
