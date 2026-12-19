import { describe, expect, it } from 'vitest';
import { read } from '../../../../test/fixtures/model-subject';
import { createGraphqlTypeContext } from '../../output/codegen';
import { readDependency, readModelValue } from './value.lib';

describe('model property value', () => {
  it('rejects an ID marker attached to a numeric type', () => {
    const { type, reader } = read("number & Readonly<{ __zeltGraphqlScalar?: 'ID' }>");
    expect(readModelValue(type, reader, createGraphqlTypeContext(), 'Thing', 'value')).toEqual({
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
    ["'a' | 'b'", { kind: 'enum', name: 'ThingValue' }],
    ["('a' | 'b')[]", { kind: 'array', item: { kind: 'enum', name: 'ThingValue' } }],
    [
      "readonly ('a' | 'b')[] | null",
      { kind: 'nullable', inner: { kind: 'array', item: { kind: 'enum', name: 'ThingValue' } } },
    ],
    ["Omit<Thing, '$code'>", { kind: 'object', name: 'ThingValue' }],
    ["string & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["'Ada' & Readonly<{ __brand: 'Name' }>", { kind: 'scalar', name: 'string' }],
    ["1 & Readonly<{ __brand: 'Score' }>", { kind: 'scalar', name: 'number' }],
    ["ID<'u1' & Readonly<{ __brand: 'UserId' }>>", { kind: 'scalar', name: 'ID' }],
  ])('%s → %o', (form, value) => {
    const { type, reader } = read(form);
    expect(readModelValue(type, reader, createGraphqlTypeContext(), 'Thing', 'value')).toEqual({
      kind: 'ok',
      value,
    });
  });
});

it('bounds recursive lists even in private dependencies', () => {
  const { type, reader } = read('Loop<string>', 'type Loop<T> = readonly Loop<T[]>[];');
  expect(readDependency(type, reader)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('nested lists'),
  });
});
