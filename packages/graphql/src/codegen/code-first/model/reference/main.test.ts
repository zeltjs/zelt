import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readReference } from './main';

describe('model reference', () => {
  it.each([
    ['ModelRef<Thing>', { kind: 'one', nullable: false }],
    ['ModelRef<Thing> | null', { kind: 'one', nullable: true }],
    ['readonly ModelAlias[]', { kind: 'many', nullable: false, itemNullable: false }],
    ['readonly (ModelRef<Thing> | null)[]', { kind: 'many', nullable: false, itemNullable: true }],
  ])('%s has shape %o', (form, shape) => {
    const { type, reader } = read(form);
    expect(readReference(type, reader)).toMatchObject({ kind: 'ok', value: { shape } });
  });

  it.each([
    [
      'ModelRef<Thing> | undefined',
      'rejected: references cannot be undefined; return null instead',
    ],
    [
      'readonly (ModelRef<Thing> | undefined)[]',
      'rejected: references cannot be undefined; return null instead',
    ],
    ["Pick<Thing, 'id'>", 'absent'],
    ["Pick<Thing, 'id' | 'label'>", 'absent'],
    ['string', 'absent'],
  ])('%s → %s', (form, expected) => {
    const { type, reader } = read(form);
    expect(outcome(readReference(type, reader))).toBe(expected);
  });
});

it.each([
  "Omit<ModelRef<Thing>, 'id'>",
  'ModelRef<Thing> & { id: never }',
  'readonly Partial<ModelRef<Thing>>[]',
  'ModelRef<Other> & string[]',
  'ModelRef<Other> & (() => void)',
])('rejects %s when the resolved type cannot guarantee a single reference', (form) => {
  const { type, reader } = read(form);
  expect(readReference(type, reader).kind).toBe('rejected');
});
