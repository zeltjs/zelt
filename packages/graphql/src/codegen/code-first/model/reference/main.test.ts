import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readReference } from './main';

describe('model reference', () => {
  it.each([
    ["Pick<Thing, 'id'>", { kind: 'one', nullable: false }],
    ["Pick<Thing, 'id'> | null", { kind: 'one', nullable: true }],
    ['readonly ThingRef[]', { kind: 'many', nullable: false, itemNullable: false }],
    [
      "readonly (Pick<Thing, 'id'> | null)[]",
      { kind: 'many', nullable: false, itemNullable: true },
    ],
  ])('%s has shape %o', (form, shape) => {
    const { type, reader } = read(form);
    expect(readReference(type, reader)).toMatchObject({ kind: 'ok', value: { shape } });
  });

  it.each([
    [
      "Pick<Thing, 'id'> | undefined",
      'rejected: references cannot be undefined; return null instead',
    ],
    [
      "readonly (Pick<Thing, 'id'> | undefined)[]",
      'rejected: references cannot be undefined; return null instead',
    ],
    [
      "Pick<Thing, 'id' | 'label'>",
      'rejected: must return Pick<Model, \'id\'>, an array of it, or a nullable form; got Pick<Thing, "id" | "label">',
    ],
    ['string', 'absent'],
  ])('%s → %s', (form, expected) => {
    const { type, reader } = read(form);
    expect(outcome(readReference(type, reader))).toBe(expected);
  });
});
