import { describe, expect, it } from 'vitest';
import { MAX_LIST_DEPTH } from '../model.types';
import { parseGraphqlModelManifest } from './model-manifest.lib';

const id = { name: 'id', optional: false, value: { kind: 'scalar', name: 'string' } };
const provider = { resolver: 'Users', method: 'provide' };
const model = { kind: 'identity', properties: [id] };
const group = { provider, mode: 'batch', dependencies: ['id'], outputs: ['label'] };
const grouped = { kind: 'grouped', properties: [id, { ...id, name: 'label' }], providers: [group] };
const models = { User: model };
const query = { kind: 'query', target: 'User', shape: { kind: 'one', nullable: false } };
const relation = {
  kind: 'relation',
  target: 'User',
  mode: 'batch',
  dependencies: ['id'],
  shape: { kind: 'many', nullable: false, itemNullable: false },
};
const fields = { Query: { user: query }, User: { friends: relation } };

const parseValue = (value: unknown) =>
  parseGraphqlModelManifest(
    {
      User: { ...grouped, properties: [id, { name: 'label', optional: false, value }] },
    },
    fields,
  );
describe('GraphQL model manifest boundary', () => {
  it('accepts complete metadata with source dependencies and recursive descriptors', () => {
    const complete = {
      User: {
        kind: 'grouped',
        providers: [{ ...group, outputs: ['$private', 'values'] }],
        properties: [
          id,
          { name: '$private', optional: true, value: { kind: 'opaque' } },
          {
            name: 'values',
            optional: false,
            value: {
              kind: 'nullable',
              inner: { kind: 'array', item: { kind: 'scalar', name: 'number' } },
            },
          },
        ],
      },
    };
    expect(parseGraphqlModelManifest(complete, fields)).toEqual({
      models: complete,
      modelFields: fields,
    });
    expect(parseGraphqlModelManifest({}, {})).toEqual({ models: {}, modelFields: {} });
  });

  it('keeps primitive validation descriptors private', () => {
    const dependency = {
      name: '$limit',
      optional: false,
      value: { kind: 'primitive', name: 'number' },
    };
    const parse = (name: string) =>
      parseGraphqlModelManifest(
        {
          User: {
            ...grouped,
            providers: [{ ...group, outputs: [name] }],
            properties: [id, { ...dependency, name }],
          },
        },
        fields,
      );
    expect(parse('$limit')?.models['User']?.properties).toContainEqual(dependency);
    expect(parse('limit')).toBeUndefined();
  });

  it('accepts identity models that only know their id', () => {
    const identity = { User: { kind: 'identity', properties: [id] } };
    expect(parseGraphqlModelManifest(identity, fields)?.models).toEqual(identity);
    expect(
      parseGraphqlModelManifest(
        { User: { kind: 'identity', properties: [id, { ...id, name: 'name' }] } },
        fields,
      ),
    ).toBeUndefined();
  });

  it('rejects model metadata without a kind from earlier builds', () => {
    expect(
      parseGraphqlModelManifest({ User: { provider, mode: 'batch', properties: [id] } }, fields),
    ).toBeUndefined();
  });

  it('accepts an explicit ID scalar as the model identifier', () => {
    const idModels = {
      User: {
        ...model,
        properties: [{ ...id, value: { kind: 'scalar', name: 'ID' } }],
      },
    };
    expect(parseGraphqlModelManifest(idModels, fields)?.models).toEqual(idModels);
  });

  it.each([
    [undefined, fields],
    [models, undefined],
    [null, fields],
    [[], fields],
    [models, []],
  ])('rejects a missing or malformed metadata pair', (rawModels, rawFields) => {
    expect(parseGraphqlModelManifest(rawModels, rawFields)).toBeUndefined();
  });

  it.each([
    { kind: 'provided', provider, mode: 'batch', properties: [id] },
    { ...grouped, providers: [{ ...group, provider: { resolver: 'Users' } }] },
    { ...grouped, providers: [{ ...group, mode: 'invalid' }] },
    { ...grouped, providers: [{ ...group, mode: undefined }] },
    { ...grouped, providers: [{ ...group, outputs: ['id'] }] },
    { ...grouped, providers: [{ ...group, dependencies: ['friends'] }] },
    { ...grouped, providers: [{ ...group, dependencies: [] }] },
    { ...grouped, providers: [group, group] },
    { ...grouped, providers: [] },
    { ...model, properties: [] },
    { ...model, properties: [id, id] },
    { ...model, properties: [{ ...id, optional: true }] },
    { ...model, properties: [{ ...id, value: { kind: 'scalar', name: 'number' } }] },
    { ...model, properties: [{ ...id, value: { kind: 'scalar', name: 'unknown' } }] },
    { ...model, properties: [{ ...id, value: { kind: 'array' } }] },
    { ...model, properties: [{ ...id, value: { kind: 'nullable' } }] },
    { ...model, properties: [{ ...id, value: { kind: 'invalid' } }] },
  ])(
    'rejects invalid providers, duplicate properties and invalid identity descriptors',
    (invalid) => {
      expect(parseGraphqlModelManifest({ User: invalid }, fields)).toBeUndefined();
    },
  );

  it.each([
    { ...query, kind: 'invalid' },
    { ...query, target: 'Missing' },
    { ...query, target: 'toString' },
    { ...query, shape: { kind: 'one' } },
    { ...query, shape: { kind: 'many', nullable: true } },
    { ...query, shape: { kind: 'invalid', nullable: false } },
  ])('rejects invalid query descriptors', (invalid) => {
    expect(parseGraphqlModelManifest(models, { Query: { user: invalid } })).toBeUndefined();
  });

  it.each([
    { ...relation, mode: 'invalid' },
    { ...relation, target: 'Missing' },
    { ...relation, dependencies: ['id', 'id'] },
    { ...relation, dependencies: ['unknown'] },
    { ...relation, dependencies: [1] },
    { ...relation, dependencies: null },
    { ...relation, dependencies: [] },
    { kind: 'computed', mode: 'single', dependencies: ['id'], value: id.value },
  ])('rejects invalid relation metadata and legacy computed fields', (invalid) => {
    expect(parseGraphqlModelManifest(models, { User: { field: invalid } })).toBeUndefined();
  });

  it('rejects fields registered on an invalid owner', () => {
    expect(parseGraphqlModelManifest(models, { User: { user: query } })).toBeUndefined();
    expect(parseGraphqlModelManifest(models, { Missing: { friend: relation } })).toBeUndefined();
    expect(
      parseGraphqlModelManifest(models, {
        Query: { field: { ...relation, mode: 'single', dependencies: [] } },
      }),
    ).toBeUndefined();
  });

  it('rejects sparse property and dependency arrays', () => {
    const sparse: unknown[] = [];
    sparse.length = 1;
    expect(
      parseGraphqlModelManifest({ User: { ...model, properties: sparse } }, fields),
    ).toBeUndefined();
    expect(
      parseGraphqlModelManifest(models, { User: { field: { ...relation, dependencies: sparse } } }),
    ).toBeUndefined();
  });

  it('preserves single modes on providers and relations', () => {
    const singleModels = { User: { ...grouped, providers: [{ ...group, mode: 'single' }] } };
    const singleFields = {
      User: { friends: { ...relation, mode: 'single', dependencies: ['label'] } },
    };
    expect(parseGraphqlModelManifest(singleModels, singleFields)).toEqual({
      models: singleModels,
      modelFields: singleFields,
    });
  });

  it('counts only arrays when bounding optional and nullable lists', () => {
    const both = (inner: unknown) => ({ kind: 'optional', inner: { kind: 'nullable', inner } });
    let value = both(id.value);
    for (let i = 0; i < MAX_LIST_DEPTH; i++) value = both({ kind: 'array', item: value });
    expect(parseValue(value)).toBeDefined();
    expect(parseValue({ kind: 'array', item: value })).toBeUndefined();
  });

  it.each([
    { kind: 'nullable', inner: { kind: 'nullable', inner: id.value } },
    { kind: 'optional', inner: { kind: 'optional', inner: id.value } },
    { kind: 'nullable', inner: { kind: 'optional', inner: id.value } },
    { kind: 'optional', inner: { kind: 'array', item: { kind: 'opaque' } } },
    { kind: 'nullable', inner: { kind: 'primitive', name: 'number' } },
  ])('rejects malformed wrappers and nested private values', (value) => {
    expect(parseValue(value)).toBeUndefined();
  });
});
