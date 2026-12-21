import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readSupply } from './supply.lib';

describe('provider supply', () => {
  it.each([
    ['Pick<Thing,keyof Thing>', ['id', 'label', '$code']],
    ["Pick<Thing, 'id' | '$code'>", ['id', '$code']],
    ["Pick<Thing, 'label'>", ['label']],
  ])('%s supplies %o', (form, keys) => {
    const { type, thing, reader } = read(form);
    expect(readSupply(type, thing, reader)).toEqual({ kind: 'ok', value: keys });
  });

  it.each([
    [
      'Thing | null',
      'rejected: provider result cannot be null; throw when a requested id has no data',
    ],
    [
      'Thing',
      'rejected: provider result must be Pick<Model, keys>. If using an alias, write Pick<Model, keys> directly',
    ],
    ['Thing | undefined', 'rejected: provider result must be Pick<Model, keys>'],
    ["Pick<Other, 'id'>", 'rejected: provider result must be Pick<Model, keys>'],
  ])('%s → %s', (form, expected) => {
    const { type, thing, reader } = read(form);
    expect(outcome(readSupply(type, thing, reader))).toBe(expected);
  });
});
