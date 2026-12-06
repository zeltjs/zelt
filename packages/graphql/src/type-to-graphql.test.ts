import type { TypeInfo, TypeName } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';

import type { GraphqlOutputTypeInfo } from './type-to-graphql.lib';
import {
  convertTypeInfoToGraphqlRef,
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
  typeInfoToGraphqlType,
} from './type-to-graphql.lib';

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

    expect(() => typeInfoToGraphqlType(typeInfo, 'Mixed')).toThrow(
      /Unsupported GraphQL output union at Mixed/,
    );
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

    convertTypeInfoToGraphqlRef(enumA, ctx, 'Status');
    expect(() => convertTypeInfoToGraphqlRef(enumB, ctx, 'Status')).toThrow(/duplicate.*enum/i);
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
    convertTypeInfoToGraphqlRef(levelEnum, enumFirst, 'Level');
    expect(() => convertTypeInfoToGraphqlRef(levelObject, enumFirst, 'Level')).toThrow(
      /type name conflict: Level/,
    );

    const objectFirst = createGraphqlTypeContext();
    convertTypeInfoToGraphqlRef(levelObject, objectFirst, 'Level');
    expect(() => convertTypeInfoToGraphqlRef(levelEnum, objectFirst, 'Level')).toThrow(
      /type name conflict: Level/,
    );
  });

  it('rejects direct object names that collide with model or built-in type names', () => {
    const ctx = createGraphqlTypeContext(new Set(['Score']));
    const object = {
      kind: 'object',
      properties: [{ name: 'value', optional: false, type: { kind: 'primitive', type: 'number' } }],
    } satisfies TypeInfo;

    expect(() => convertTypeInfoToGraphqlRef(object, ctx, 'Score')).toThrow(
      /type name conflict: Score/,
    );
    expect(() => convertTypeInfoToGraphqlRef(object, ctx, 'Query')).toThrow(
      /cannot be published as Query\. GraphQL reserves Query, Mutation and Subscription/,
    );
  });

  it('rejects two unnamed objects under one name whose fields differ in type', () => {
    const ctx = createGraphqlTypeContext();
    const named = (type: 'string' | 'number') =>
      ({
        kind: 'object',
        properties: [{ name: 'name', optional: false, type: { kind: 'primitive', type } }],
      }) satisfies TypeInfo;

    convertTypeInfoToGraphqlRef(named('string'), ctx, 'User');
    expect(() => convertTypeInfoToGraphqlRef(named('number'), ctx, 'User')).toThrow(
      /duplicate.*field/i,
    );
  });
});

const declared = (name: string, identity = name): TypeName => ({
  name,
  identity,
  declaration: `/src/${name}.ts:1:1`,
  text: name,
  typeArguments: [],
});

const text: GraphqlOutputTypeInfo = { kind: 'primitive', type: 'string' };

const object = (
  name: TypeName,
  properties: Readonly<Record<string, GraphqlOutputTypeInfo>>,
): GraphqlOutputTypeInfo => ({
  kind: 'object',
  name,
  properties: Object.entries(properties).map(([key, type]) => ({
    name: key,
    type,
    optional: false,
  })),
});

const holder = (properties: Readonly<Record<string, GraphqlOutputTypeInfo>>) =>
  object(declared('Holder'), properties);

describe('declared types are defined once and referenced by identity', () => {
  const user = declared('User');
  // A generic type takes its own name wherever it is nested.
  const box: TypeName = {
    ...declared('Box'),
    text: 'Box<string>',
    typeArguments: [{ kind: 'primitive', type: 'string', text: 'string' }],
  };

  it('resolves a reference to the definition met earlier', () => {
    const result = typeInfoToGraphqlType(
      holder({ first: object(box, { id: text }), second: { kind: 'reference', name: box } }),
    );
    expect(result.definitions).toEqual([
      'type Holder {\n  first: BoxString!\n  second: BoxString!\n}',
      'type BoxString {\n  id: String!\n}',
    ]);
  });

  it('closes a recursive type through a reference to itself', () => {
    const category = declared('Category');
    const result = typeInfoToGraphqlType(
      object(category, {
        name: text,
        children: { kind: 'array', items: { kind: 'reference', name: category } },
      }),
    );
    expect(result.definitions).toEqual([
      'type Category {\n  name: String!\n  children: [Category!]!\n}',
    ]);
  });

  it('does not walk a type again when its identity is already defined', () => {
    const ctx = createGraphqlTypeContext();
    convertTypeInfoToGraphqlRef(object(user, { id: text }), ctx);
    // Walking this second definition would fail on its unknown property type.
    const again = object(user, { id: { kind: 'unknown' } });

    expect(convertTypeInfoToGraphqlRef(again, ctx).type).toBe('User');
    expect(renderGraphqlDefinitions(ctx)).toEqual(['type User {\n  id: String!\n}']);
  });

  it('rejects one identity that is defined with two sets of properties', () => {
    const ctx = createGraphqlTypeContext();
    convertTypeInfoToGraphqlRef(object(user, { id: text, name: text }), ctx);

    expect(() => convertTypeInfoToGraphqlRef(object(user, { id: text, title: text }), ctx)).toThrow(
      'GraphQL type User (/src/User.ts:1:1) is one declaration with two different sets of properties, { id, name } and { id, title }',
    );
  });

  it('rejects two identities under one name and reports both declarations', () => {
    const ctx = createGraphqlTypeContext();
    convertTypeInfoToGraphqlRef(object(declared('User', 'a'), { id: text }), ctx);

    expect(() =>
      convertTypeInfoToGraphqlRef(
        object({ ...declared('User', 'b'), text: 'Other' }, { id: text }),
        ctx,
      ),
    ).toThrow(
      'GraphQL type name conflict: User names both User (/src/User.ts:1:1) and Other (/src/User.ts:1:1)',
    );
  });

  it('shows both identities when the two types are written alike', () => {
    const ctx = createGraphqlTypeContext();
    convertTypeInfoToGraphqlRef(object(declared('User', 'a'), { id: text }), ctx);

    expect(() =>
      convertTypeInfoToGraphqlRef(object(declared('User', 'b'), { id: text }), ctx),
    ).toThrow(
      'GraphQL type name conflict: User names two different types that are both written User (/src/User.ts:1:1). One resolves to a and the other to b.',
    );
  });

  it('publishes a type marked as a scalar under the name the scalar states', () => {
    const published: unknown[] = [];
    const ctx = createGraphqlTypeContext(new Set(), (...use) => published.push(use));
    const ref = convertTypeInfoToGraphqlRef(
      holder({
        price: { kind: 'opaque', tag: 'Cents', variant: 1 },
        id: { kind: 'opaque', tag: 'ID', variant: 0 },
      }),
      ctx,
      'Holder',
    );
    expect(ref.type).toBe('Holder');
    expect(published).toEqual([['Cents', 1, 'Holder.price']]);
    expect(renderGraphqlDefinitions(ctx)).toEqual([
      'scalar Cents',
      'type Holder {\n  price: Cents!\n  id: ID!\n}',
    ]);
  });

  it('rejects two scalar names that become one GraphQL name', () => {
    const ctx = createGraphqlTypeContext(new Set(), () => undefined);
    convertTypeInfoToGraphqlRef({ kind: 'opaque', tag: 'cents', variant: 0 }, ctx);
    expect(() =>
      convertTypeInfoToGraphqlRef({ kind: 'opaque', tag: 'Cents', variant: 0 }, ctx),
    ).toThrow(
      'GraphQL scalar name conflict: Cents names both the scalar cents and the scalar Cents. A schema holds one scalar of a name: rename one of the two.',
    );
  });

  it('reports a marker that could not be read where the type is published', () => {
    const ctx = createGraphqlTypeContext(new Set(), () => undefined);
    expect(() =>
      convertTypeInfoToGraphqlRef(
        holder({ price: { kind: 'opaque', problem: 'The marker is broken.' } }),
        ctx,
        'Holder',
      ),
    ).toThrow('The marker is broken. The type is published at Holder.price.');
  });

  it('rejects a scalar when no program is there to read its types from', () => {
    expect(() => typeInfoToGraphqlType({ kind: 'opaque', tag: 'Cents', variant: 0 })).toThrow(
      'GraphQL scalar Cents at the output type cannot be published',
    );
  });

  it('rejects a reference whose definition was never met', () => {
    expect(() => typeInfoToGraphqlType({ kind: 'reference', name: user })).toThrow(
      'GraphQL type User (/src/User.ts:1:1) at the output type is referenced but not defined',
    );
  });
});
