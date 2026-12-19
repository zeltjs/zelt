import { expect, it } from 'vitest';
import type { GraphqlModelField, GraphqlModelProperty, GraphqlProvider } from '../model.types';
import type { GraphqlOutputValue } from '../value/main';
import { MAX_LIST_DEPTH } from '../value/main';
import { validateModelGraph } from './main';

const property = (name: string): GraphqlModelProperty => ({
  name,
  optional: false,
  visibility: 'public',
  value: { nullable: false, undefinable: false, type: { kind: 'scalar', name: 'string' } },
});
const provider = (output: string, input: string): GraphqlProvider => ({
  invocation: { resolver: 'Records', method: output },
  mode: 'single',
  outputs: [output],
  dependencies: [input],
});
const relation = (target: string): GraphqlModelField => ({
  kind: 'relation',
  invocation: { resolver: 'R', method: 'next' },
  target,
  shape: { kind: 'one', nullable: true },
  mode: 'single',
  dependencies: ['id'],
});
const model = (...providers: GraphqlProvider[]) => ({
  kind: 'grouped' as const,
  properties: [property('id'), property('first'), property('second')],
  providers,
});

it('validates model declarations independently of the outputs actually supplied', () => {
  const partial = model(provider('first', 'id'));
  expect(validateModelGraph({ Row: partial }, {})).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('Row.second has no resolver'),
  });
});

it.each([
  ['first', 'first', 'Row.first -> Row.first'],
  ['second', 'first', 'Row.first -> Row.second -> Row.first'],
])('rejects dependency cycles through %s', (first, second, path) => {
  const row = model(provider('first', first), provider('second', second));
  expect(validateModelGraph({ Row: row }, {})).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining(path),
  });
});

it('allows a cycle of relations and providers declared in reverse dependency order', () => {
  const row = model(provider('second', 'first'), provider('first', 'id'));
  const fields = { Row: { next: relation('Peer') }, Peer: { previous: relation('Row') } };
  const result = validateModelGraph({ Row: row, Peer: row }, fields);
  expect(result.kind).toBe('ok');
  expect(validateModelGraph({ Row: row }, fields)).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('unknown target Peer'),
  });
});

it('rejects a provider claiming a relation or depending on one', () => {
  const fields = { Row: { next: relation('Row') } };
  const first = provider('first', 'id');
  const second = provider('second', 'id');
  expect(
    validateModelGraph({ Row: model(first, second, provider('next', 'id')) }, fields),
  ).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('duplicate field Row.next'),
  });
  expect(
    validateModelGraph({ Row: model(first, provider('second', 'next')) }, fields),
  ).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('dependency next is a relation'),
  });
});

it.each(['Query', 'Mutation', 'Subscription'])('rejects the root %s as a model', (name) => {
  expect(
    validateModelGraph({ [name]: model(provider('first', 'id'), provider('second', 'id')) }, {})
      .kind,
  ).toBe('rejected');
});

it('rejects disjoint declarations for the same provider invocation', () => {
  const first = provider('first', 'id');
  const second = { ...first, outputs: ['second'] };
  expect(validateModelGraph({ Row: model(first, second) }, {})).toMatchObject({
    kind: 'rejected',
    reason: expect.stringContaining('duplicate provider'),
  });
});

it('limits the depth of typed values even when neither reader was used', () => {
  let value: GraphqlOutputValue = {
    type: { kind: 'scalar', name: 'string' },
    nullable: true,
    undefinable: true,
  };
  const check = (value: GraphqlOutputValue) =>
    validateModelGraph(
      {
        Row: {
          kind: 'grouped',
          properties: [
            property('id'),
            { name: 'data', optional: true, visibility: 'public', value },
          ],
          providers: [provider('data', 'id')],
        },
      },
      {},
    );
  for (let n = 0; n < MAX_LIST_DEPTH; n++)
    value = { type: { kind: 'array', item: value }, nullable: true, undefinable: true };
  expect(check(value).kind).toBe('ok');
  expect(
    check({ type: { kind: 'array', item: value }, nullable: false, undefinable: false }).kind,
  ).toBe('rejected');
});
