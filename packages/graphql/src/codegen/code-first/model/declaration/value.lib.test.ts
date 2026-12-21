import { describe, expect, it } from 'vitest';
import { read } from '../../../../test/fixtures/model-subject';
import { createGraphqlTypeContext } from '../../output/codegen';
import { readModelValue } from './value.lib';

const required = (type: unknown) => ({ type, nullable: false, undefinable: false });

describe('model property value', () => {
  it('rejects an ID marker attached to a numeric type', () => {
    const { type, reader } = read('number & Omit<ID, keyof string>');
    expect(readModelValue(type, reader, createGraphqlTypeContext(), 'Thing', 'value')).toEqual({
      kind: 'rejected',
      reason: 'ID must be a string',
    });
  });
  it('prefers an outer custom scalar over an inner ID brand', () => {
    const { type, reader } = read(
      'GqlOutput<typeof MaskedId>',
      `import type { GqlOutput, GqlScalar } from '../../authoring/scalar/main';
declare const MaskedId: GqlScalar<'MaskedId', ID>;`,
    );
    expect(
      readModelValue(
        type,
        reader,
        createGraphqlTypeContext(new Set(['MaskedId'])),
        'Thing',
        'value',
      ),
    ).toEqual({
      kind: 'ok',
      value: required({ kind: 'customScalar', name: 'MaskedId' }),
    });
  });
  it.each([
    ['ID', { kind: 'scalar', name: 'ID' }],
    ['string', { kind: 'scalar', name: 'string' }],
    ['boolean', { kind: 'scalar', name: 'boolean' }],
    ['readonly number[]', { kind: 'array', item: required({ kind: 'scalar', name: 'number' }) }],
    ["'a' | 'b'", { kind: 'enum', name: 'ThingValue' }],
    ["('a' | 'b')[]", { kind: 'array', item: required({ kind: 'enum', name: 'ThingValue' }) }],
    ["Omit<Thing, '$code'>", { kind: 'object', name: 'ThingValue' }],
    ["string & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["'Ada' & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["1 & Readonly<{ __brand: 'Score' }>", { kind: 'scalar', name: 'number' }],
    ["ID<'u1' & Readonly<{ __brand: 'UserId' }>>", { kind: 'scalar', name: 'ID' }],
  ])('%s → %o', (form, value) => {
    const { type, reader } = read(form);
    expect(readModelValue(type, reader, createGraphqlTypeContext(), 'Thing', 'value')).toEqual({
      kind: 'ok',
      value: required(value),
    });
  });
});

it('distinguishes nullable lists from undefinable elements and keeps enum identity', () => {
  const { type, reader } = read("readonly ('a'|'b'|undefined)[]|null");
  expect(readModelValue(type, reader, createGraphqlTypeContext(), 'Thing', 'value')).toEqual({
    kind: 'ok',
    value: {
      nullable: true,
      undefinable: false,
      type: {
        kind: 'array',
        item: { nullable: false, undefinable: true, type: { kind: 'enum', name: 'ThingValue' } },
      },
    },
  });
});
