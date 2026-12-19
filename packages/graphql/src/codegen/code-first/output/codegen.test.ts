import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';
import { MAX_LIST_DEPTH } from '../../../runtime/value/main';
import { read } from '../../../test/fixtures/model-subject';
import {
  convertOutput,
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
  typeInfoToGraphqlType,
} from './codegen';
import { readOutput } from './main';
import { fromTypeInfo } from './type-info.lib';

describe('typeInfoToGraphqlType', () => {
  it('converts nullable arrays and string literal unions', () => {
    const typeInfo = {
      kind: 'union',
      types: [
        {
          kind: 'array',
          items: {
            kind: 'object',
            properties: [
              {
                name: 'id',
                optional: false,
                type: { kind: 'primitive', type: 'string' },
              },
              {
                name: 'status',
                optional: false,
                type: {
                  kind: 'union',
                  types: [
                    { kind: 'literal', value: 'draft' },
                    { kind: 'literal', value: 'published' },
                  ],
                },
              },
            ],
          },
        },
        { kind: 'primitive', type: 'null' },
      ],
    } satisfies TypeInfo;

    const result = typeInfoToGraphqlType(typeInfo, 'PostPublic');

    expect(result.type).toBe('[PostPublic!]');
    expect(result.definitions).toContain(`type PostPublic {
  id: String!
  status: PostPublicStatus!
}`);
    expect(result.definitions).toContain(`enum PostPublicStatus {
  DRAFT
  PUBLISHED
}`);
  });

  it('rejects property names that are not valid GraphQL identifiers', () => {
    const typeInfo = {
      kind: 'object',
      properties: [
        {
          name: 'foo bar',
          optional: false,
          type: { kind: 'primitive', type: 'string' },
        },
      ],
    } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'Weird')).toThrow(/field name/i);
  });

  it('rejects named types that have no registered definition', () => {
    const typeInfo = {
      kind: 'object',
      properties: [
        {
          name: 'author',
          optional: false,
          type: { kind: 'named', name: 'AuthorPublic', module: '', isExported: true },
        },
      ],
    } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'PostPublic')).toThrow(
      /unregistered.*AuthorPublic/i,
    );
  });

  it('rejects ref types that have no registered definition', () => {
    const typeInfo = {
      kind: 'ref',
      name: 'UnknownRef',
    } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'Hint')).toThrow(/unregistered.*UnknownRef/i);
  });

  it('rejects unknown output type', () => {
    const typeInfo = { kind: 'unknown' } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'Hint')).toThrow(/unknown/i);
  });

  it('rejects anonymous object without a name hint', () => {
    const typeInfo = {
      kind: 'object',
      properties: [{ name: 'id', optional: false, type: { kind: 'primitive', type: 'string' } }],
    } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo)).toThrow(/name hint/i);
  });

  it('rejects unsupported union of mixed primitives', () => {
    const typeInfo = {
      kind: 'union',
      types: [
        { kind: 'primitive', type: 'string' },
        { kind: 'primitive', type: 'number' },
      ],
    } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'Mixed')).toThrow(/limited/i);
  });

  it('accepts a Promise only as the outer type', () => {
    const inner = { kind: 'primitive', type: 'string' } satisfies TypeInfo;
    expect(typeInfoToGraphqlType({ kind: 'promise', inner }, 'Hint').type).toBe('String!');
    const nested = {
      kind: 'object',
      properties: [{ name: 'x', optional: false, type: { kind: 'promise', inner } }],
    } satisfies TypeInfo;
    expect(() => typeInfoToGraphqlType(nested, 'Hint')).toThrow(/outer resolver return type/);
  });

  it('rejects bare undefined output type', () => {
    const typeInfo = { kind: 'primitive', type: 'undefined' } satisfies TypeInfo;

    expect(() => typeInfoToGraphqlType(typeInfo, 'Hint')).toThrow(/undefined/i);
  });
});

// Public API creates a fresh context per call, so duplicate registration
// errors are only reachable through the lower-level API.
describe('typeInfoToGraphqlType internal error paths', () => {
  it('rejects duplicate enum with incompatible values', () => {
    const ctx = createGraphqlTypeContext();
    const enumA = {
      kind: 'union',
      types: [{ kind: 'literal', value: 'a' } as const, { kind: 'literal', value: 'b' } as const],
    } satisfies TypeInfo;
    const enumB = {
      kind: 'union',
      types: [{ kind: 'literal', value: 'x' } as const, { kind: 'literal', value: 'y' } as const],
    } satisfies TypeInfo;

    convertOutput(fromTypeInfo(enumA), ctx, 'Status');
    expect(() => convertOutput(fromTypeInfo(enumB), ctx, 'Status')).toThrow(/duplicate.*enum/i);
  });

  it('rejects type names shared across GraphQL type kinds instead of renaming them', () => {
    const levelEnum = {
      kind: 'union',
      types: [
        { kind: 'literal', value: 'low' } as const,
        { kind: 'literal', value: 'high' } as const,
      ],
    } satisfies TypeInfo;
    const levelObject = {
      kind: 'object',
      properties: [{ name: 'value', optional: false, type: { kind: 'primitive', type: 'number' } }],
    } satisfies TypeInfo;

    const enumFirst = createGraphqlTypeContext();
    convertOutput(fromTypeInfo(levelEnum), enumFirst, 'Level');
    expect(() => convertOutput(fromTypeInfo(levelObject), enumFirst, 'Level')).toThrow(
      /type name conflict: Level/,
    );

    const objectFirst = createGraphqlTypeContext();
    convertOutput(fromTypeInfo(levelObject), objectFirst, 'Level');
    expect(() => convertOutput(fromTypeInfo(levelEnum), objectFirst, 'Level')).toThrow(
      /type name conflict: Level/,
    );
  });

  it('rejects direct object names that collide with model or built-in type names', () => {
    const ctx = createGraphqlTypeContext();
    ctx.definitions.set('Score', { kind: 'model' });
    const object = {
      kind: 'object',
      properties: [{ name: 'value', optional: false, type: { kind: 'primitive', type: 'number' } }],
    } satisfies TypeInfo;

    expect(() => convertOutput(fromTypeInfo(object), ctx, 'Score')).toThrow(
      /type name conflict: Score/,
    );
    expect(() => convertOutput(fromTypeInfo(object), ctx, 'Query')).toThrow(
      /type name conflict: Query/,
    );
  });

  it('rejects duplicate field with incompatible type', () => {
    const type = {
      kind: 'object',
      properties: [
        { name: 'name', optional: false, type: { kind: 'primitive', type: 'string' } },
        { name: 'name', optional: false, type: { kind: 'primitive', type: 'number' } },
      ],
    } satisfies TypeInfo;
    expect(() => typeInfoToGraphqlType(type, 'User')).toThrow(/duplicate.*field/i);
  });
});

it('emits one definition per named type in a shared output graph', () => {
  const declarations = ['type L0 = { value: string };'];
  for (let i = 1; i <= 22; i++) declarations.push(`type L${i} = {left:L${i - 1};right:L${i - 1}};`);
  const { type, reader } = read('L22', declarations.join('\n'));
  const ctx = createGraphqlTypeContext();
  const output = readOutput(type, reader, ctx.outputTypes);
  if (output.kind === 'rejected') throw new Error(output.reason);
  convertOutput(output.value, ctx, 'L22');
  const definitions = renderGraphqlDefinitions(ctx);
  expect(definitions).toHaveLength(23);
  expect(definitions).toContain('type L22 {\n  left: L21!\n  right: L21!\n}');
});

it('reads a shared array and union graph once before rejecting the unsupported union', () => {
  const declarations = ['type A0=string;'];
  for (let i = 1; i <= 22; i++) declarations.push(`type A${i}=A${i - 1}[] | A${i - 1}[][];`);
  const { type, reader } = read('A22', declarations.join('\n'));
  const ctx = createGraphqlTypeContext();
  expect(readOutput(type, reader, ctx.outputTypes)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringMatching(/unsupported union/),
  });
});

it('bounds fresh generic instantiations by the number of distinct object types', () => {
  const { type, reader } = read('Grow<string>', 'type Grow<T>={ next: Grow<T[]> };');
  const result = readOutput(type, reader, createGraphqlTypeContext().outputTypes);
  expect(result).toMatchObject({
    kind: 'rejected',
    reason: expect.stringMatching(/Grow.*exceeds 10000 distinct object types/),
  });
});

it('rejects recursive list types even across generic instantiations', () => {
  const { type, reader } = read('Loop<string>', 'type Loop<T> = readonly Loop<T>[];');
  expect(readOutput(type, reader, createGraphqlTypeContext().outputTypes)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('recursive output type'),
  });
});

it('rejects infinitely expanding lists even when the type changes at each level', () => {
  const { type, reader } = read('Loop<string>', 'type Loop<T> = readonly Loop<T[]>[];');
  expect(readOutput(type, reader, createGraphqlTypeContext().outputTypes)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('nested lists'),
  });
});

it('counts array layers in inspected types without charging nullability', () => {
  let value: TypeInfo = { kind: 'primitive', type: 'string' };
  for (let i = 0; i < MAX_LIST_DEPTH; i++) {
    value = {
      kind: 'union',
      types: [
        { kind: 'array', items: value },
        { kind: 'primitive', type: 'null' },
        { kind: 'primitive', type: 'undefined' },
      ],
    };
  }
  const result = typeInfoToGraphqlType(value);
  expect(result.type).toBe(`${'['.repeat(MAX_LIST_DEPTH)}String!${']'.repeat(MAX_LIST_DEPTH)}`);
  expect(() => typeInfoToGraphqlType({ kind: 'array', items: value })).toThrow(/nested lists/);
});

it('starts a new list depth at an object field', () => {
  let type: TypeInfo = { kind: 'primitive', type: 'string' };
  for (let i = 0; i < MAX_LIST_DEPTH; i++) type = { kind: 'array', items: type };
  const result = typeInfoToGraphqlType(
    {
      kind: 'array',
      items: { kind: 'object', properties: [{ name: 'items', optional: false, type }] },
    },
    'Page',
  );
  expect(result.type).toBe('[Page!]!');
  expect(result.definitions[0]).toContain(`items: ${'['.repeat(MAX_LIST_DEPTH)}`);
});

it.each(['Query', 'Mutation', 'Subscription'])(
  'rejects a reserved but undefined reference to %s',
  (name) => {
    expect(() => typeInfoToGraphqlType({ kind: 'ref', name })).toThrow(/unregistered/i);
  },
);

it.each(['null', 'undefined'] as const)(
  'preserves boolean literals when TypeInfo also includes %s',
  (type) => {
    expect(
      typeInfoToGraphqlType({
        kind: 'union',
        types: [
          { kind: 'literal', value: false },
          { kind: 'literal', value: true },
          { kind: 'primitive', type },
        ],
      }),
    ).toEqual({ type: 'Boolean', nullable: true, definitions: [] });
  },
);
