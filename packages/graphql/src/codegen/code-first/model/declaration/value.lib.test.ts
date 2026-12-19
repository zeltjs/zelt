import { describe, expect, expectTypeOf, it } from 'vitest';
import type { GraphqlPrivateValue, renderOutputValue } from '../../../../runtime/value/main';
import { read } from '../../../../test/fixtures/model-subject';
import { createGraphqlTypeContext } from '../../output/codegen';
import { readDependency, readModelValue } from './value.lib';

const required = (type: unknown) => ({ type, nullable: false, undefinable: false });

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

it('bounds recursive lists even in private dependencies', () => {
  const { type, reader } = read('Loop<string>', 'type Loop<T> = readonly Loop<T[]>[];');
  expect(readDependency(type, reader)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('nested lists'),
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

it('keeps private values outside the SDL renderer contract', () => {
  expectTypeOf<GraphqlPrivateValue>().not.toExtend<Parameters<typeof renderOutputValue>[0]>();
});

it.each([
  ['unknown', true, true],
  ['Date', false, false],
  ['Date | undefined', false, true],
] as const)(
  'preserves nullish values allowed by a private %s dependency',
  (form, nullable, undefinable) => {
    const { type, reader } = read(form);
    expect(readDependency(type, reader)).toEqual({
      kind: 'ok',
      value: { type: { kind: 'opaque' }, nullable, undefinable },
    });
  },
);
