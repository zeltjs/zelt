import { describe, expect, it } from 'vitest';
import { read } from '../../../../test/fixtures/model-subject';
import { readModelValue } from './value.lib';

describe('model property value', () => {
  it.each([
    ['ID', { kind: 'scalar', name: 'ID' }],
    ['string', { kind: 'scalar', name: 'string' }],
    ['boolean', { kind: 'scalar', name: 'boolean' }],
    ['readonly number[]', { kind: 'array', item: { kind: 'scalar', name: 'number' } }],
    ['string | null', { kind: 'nullable', inner: { kind: 'scalar', name: 'string' } }],
    ["'a' | 'b'", { kind: 'opaque' }],
    ['Date', { kind: 'opaque' }],
    ["string & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["'Ada' & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["1 & Readonly<{ __brand: 'Score' }>", { kind: 'scalar', name: 'number' }],
    ["ID<'u1' & Readonly<{ __brand: 'UserId' }>>", { kind: 'scalar', name: 'ID' }],
    ["number & Readonly<{ __zeltGraphqlScalar?: 'ID' }>", { kind: 'scalar', name: 'number' }],
  ])('%s → %o', (form, value) => {
    const { type, reader } = read(form);
    expect(readModelValue(type, reader)).toEqual(value);
  });
});
