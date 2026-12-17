import { describe, expect, it } from 'vitest';
import { read } from '../../../../test/fixtures/model-subject';
import { readModelValue } from './value.lib';

describe('model property value', () => {
  it('rejects an ID marker attached to a numeric type', () => {
    const { type, reader } = read("number & Readonly<{ __zeltGraphqlScalar?: 'ID' }>");
    expect(readModelValue(type, reader)).toEqual({
      kind: 'rejected',
      reason: 'ID must be a string',
    });
  });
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
  ])('%s → %o', (form, value) => {
    const { type, reader } = read(form);
    expect(readModelValue(type, reader)).toEqual({ kind: 'ok', value });
  });
});
