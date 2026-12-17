import { describe, expect, it } from 'vitest';
import { outcome, read } from '../../../../test/fixtures/model-subject';
import { readModelDeclaration } from './main';

describe('model declaration', () => {
  it.each([
    ['Thing', 'ok'],
    ['{ id: string }', 'rejected: model must be a named object type; got { id: string; }'],
    ['Identity<Thing>', 'ok'],
    ['string', 'rejected: model must be a named object type; got string'],
  ])('%s → %s', (form, expected) => {
    const { type, reader } = read(form);
    expect(outcome(readModelDeclaration(type, reader))).toBe(expected);
  });
});
