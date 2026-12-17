import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readPick } from './main';

describe('Pick<Model, keys>', () => {
  it.each([
    ["Pick<Thing, 'id'>", 'ok'],
    ["Pick<Thing, 'id' | 'label'>", 'ok'],
    ["Identity<Pick<Thing, 'id'>>", 'ok'],
    ['ThingRef', 'ok'],
    ['RefOf<Thing>', 'ok'],
    ['Thing', 'absent'],
    ['{ id: string }', 'absent'],
  ])('%s → %s', (form, expected) => {
    const { type, reader } = read(form);
    expect(outcome(readPick(type, reader))).toBe(expected);
  });
});

describe('Pick<Model, keys> selection', () => {
  it.each([
    ["Pick<Thing, 'id' | 'label'>", ['id', 'label']],
    ['ThingRef', ['id']],
    ['RefOf<Thing>', ['id']],
    ["Identity<Pick<Thing, '$code'>>", ['$code']],
  ])('%s picks %o from Thing', (form, keys) => {
    const { type, thing, reader } = read(form);
    expect(readPick(type, reader)).toEqual({ kind: 'ok', value: { model: thing, keys } });
  });
});
