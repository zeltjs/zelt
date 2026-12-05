import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import { clearProgramCache, getTypeMetadata } from '../inspect/index';

describe('getTypeMetadata', () => {
  it('extracts inherited methods and properties from an undecorated abstract base', async () => {
    const { Derived } = await import('./fixtures/inherited-members');
    const result = await getTypeMetadata(Derived, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    expect(result.value.props).toEqual([{ own: true }]);
    expect(result.value.methods).toMatchObject([
      {
        name: 'inherited',
        props: [{ method: 'base' }],
        params: [{ name: 'count', type: { kind: 'primitive', type: 'number' } }],
        returnType: { kind: 'primitive', type: 'string' },
      },
    ]);
    expect(result.value.properties).toMatchObject([
      {
        name: 'value',
        props: [{ column: true }],
        type: { kind: 'primitive', type: 'string' },
      },
    ]);
  });
  it('extracts members of a generic base as instantiated by the derived class', async () => {
    const { StringChild } = await import('./fixtures/inherited-members');
    const result = await getTypeMetadata(StringChild, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    expect(result.value.methods).toMatchObject([
      {
        name: 'echo',
        params: [{ name: 'value', type: { kind: 'primitive', type: 'string' } }],
        returnType: { kind: 'primitive', type: 'string' },
      },
    ]);
    expect(result.value.properties).toMatchObject([
      { name: 'value', type: { kind: 'primitive', type: 'string' } },
    ]);
  });
  it.each([
    ['inherited from an undecorated base', 'StaticChild', 'make', 'string'],
    ['shadowed by a same-named instance method', 'SameNamedMembers', 'run', 'number'],
  ] as const)(
    'extracts a static method %s from its own side',
    async (_label, exportName, name, returns) => {
      const fixtures = await import('./fixtures/inherited-members');
      const result = await getTypeMetadata(fixtures[exportName], {
        tsconfig: resolve(__dirname, '../../tsconfig.json'),
      });
      expect(result.isOk()).toBe(true);
      if (!result.isOk()) return;
      expect(result.value.methods).toMatchObject([
        {
          name,
          params: [{ name: 'count', type: { kind: 'primitive', type: 'number' } }],
          returnType: { kind: 'primitive', type: returns },
        },
      ]);
    },
  );
  it('extracts static methods and properties', async () => {
    const { StaticMembers } = await import('./fixtures/inherited-members');
    const result = await getTypeMetadata(StaticMembers, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });
    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    expect(result.value.methods).toMatchObject([
      {
        name: 'create',
        params: [{ name: 'count', type: { kind: 'primitive', type: 'number' } }],
        returnType: { kind: 'primitive', type: 'string' },
      },
    ]);
    expect(result.value.properties).toMatchObject([
      { name: 'label', type: { kind: 'primitive', type: 'string' } },
    ]);
  });
  beforeAll(() => {
    clearProgramCache();
  });

  it('extracts class metadata with methods', async () => {
    const { UserController } = await import('./fixtures/sample.controller');

    const result = await getTypeMetadata(UserController, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });

    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;

    const meta = result.value;
    expect(meta.name).toBe('UserController');
    expect(meta.props).toEqual([{ basePath: '/users' }]);
    expect(meta.methods).toHaveLength(2);

    const getUser = meta.methods.find((m) => m.name === 'getUser');
    expect(getUser).toBeDefined();
    expect(getUser?.props).toEqual([{ method: 'GET', path: '/:id' }]);
    expect(getUser?.params).toHaveLength(1);
    expect(getUser?.params[0]?.name).toBe('_id');

    expect(getUser?.returnType.kind).toBe('union');
  });

  it('treats an alias of Promise as a Promise', async () => {
    const { AliasedPromiseController } = await import('./fixtures/aliased-promise');

    const result = await getTypeMetadata(AliasedPromiseController, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });

    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;
    const loaded = (value: { kind: 'primitive'; type: string }) => ({
      kind: 'object',
      properties: [
        { name: 'loaded', type: { kind: 'literal', value: true }, optional: false },
        { name: 'value', type: value, optional: false },
      ],
    });
    const methods = result.value.methods;
    expect(methods.find((m) => m.name === 'load')?.returnType).toEqual(
      loaded({ kind: 'primitive', type: 'string' }),
    );
    expect(methods.find((m) => m.name === 'nested')?.returnType).toEqual({
      kind: 'object',
      properties: [
        {
          name: 'inner',
          type: { kind: 'promise', inner: loaded({ kind: 'primitive', type: 'number' }) },
          optional: false,
        },
      ],
    });
  });

  it('extracts property metadata', async () => {
    const { Entity } = await import('./fixtures/sample.controller');

    const result = await getTypeMetadata(Entity, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });

    expect(result.isOk()).toBe(true);
    if (!result.isOk()) return;

    const meta = result.value;
    expect(meta.properties).toHaveLength(2);

    const nameProp = meta.properties.find((p) => p.name === 'name');
    expect(nameProp?.props).toEqual([{ nullable: false }]);
    expect(nameProp?.type.kind).toBe('primitive');

    const descProp = meta.properties.find((p) => p.name === 'description');
    expect(descProp?.props).toEqual([{ nullable: true }]);
    expect(descProp?.optional).toBe(true);
  });

  it('returns error for class without metadata', async () => {
    class NoMetadata {}

    const result = await getTypeMetadata(NoMetadata, {
      tsconfig: resolve(__dirname, '../../tsconfig.json'),
    });

    expect(result.isErr()).toBe(true);
    if (result.isErr()) {
      expect(result.error.code).toBe('NO_METADATA');
    }
  });
});
