import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readPerParent } from './per-parent.lib';

describe('result per parent', () => {
  const batch = (form: string) => {
    const { type, thing, reader } = read(form);
    return readPerParent(type, { ref: { model: thing, keys: ['id'] }, batch: true }, reader);
  };

  it.each([
    ["ReadonlyMap<Thing['id'], string>", 'ok'],
    ["Map<Thing['id'], string>", 'ok'],
    [
      '{ get(key: string): string }',
      'rejected: batch methods must return a Map or ReadonlyMap keyed by parent id',
    ],
    ['ReadonlyMap<number, string>', 'rejected: Map key must match model id type'],
    ["ReadonlyMap<Thing['id'], Promise<string>>", 'rejected: batch Map values cannot be Promise'],
  ])('%s → %s', (form, expected) => {
    expect(outcome(batch(form))).toBe(expected);
  });

  it('is the return value itself for a single parent', () => {
    const { type, thing, reader } = read('string');
    expect(
      readPerParent(type, { ref: { model: thing, keys: ['id'] }, batch: false }, reader),
    ).toEqual({
      kind: 'ok',
      value: type,
    });
  });
});
