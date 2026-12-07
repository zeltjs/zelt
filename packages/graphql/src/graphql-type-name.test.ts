import type { TypeArgument, TypeName } from '@zeltjs/decorator-metadata/inspect';
import { describe, expect, it } from 'vitest';

import { compareTypeNames, nameGraphqlType } from './graphql-type-name.lib';

const spell = (argument: TypeArgument): string => argument.text;

const declared = (name: string, ...typeArguments: readonly TypeArgument[]): TypeName => {
  const text = typeArguments.length > 0 ? `${name}<${typeArguments.map(spell).join(', ')}>` : name;
  return {
    name,
    identity: `/src/${name}.ts:1:1<${typeArguments.map(spell).join(', ')}>`,
    declaration: `/src/${name}.ts:1:1`,
    text,
    typeArguments,
  };
};

const reference = (name: TypeName): TypeArgument => ({ kind: 'reference', name, text: name.text });

const literal = (value: string | number | boolean): TypeArgument => ({
  kind: 'literal',
  value,
  text: JSON.stringify(value),
});
const primitive = (type: 'string' | 'number' | 'boolean' | 'null' | 'undefined'): TypeArgument => ({
  kind: 'primitive',
  type,
  text: type,
});
const union = (...types: readonly TypeArgument[]): TypeArgument => ({
  kind: 'union',
  types,
  text: types.map(spell).join(' | '),
});
const user = reference(declared('User'));

describe('nameGraphqlType', () => {
  it.each<readonly [string, TypeArgument, string]>([
    ['a declared object', user, 'BoxUser'],
    ['a generic object', reference(declared('Page', user)), 'BoxPageUser'],
    ['string', primitive('string'), 'BoxString'],
    ['number', primitive('number'), 'BoxFloat'],
    ['boolean', primitive('boolean'), 'BoxBoolean'],
    ['a string literal', literal('low_stock'), 'BoxLowStock'],
    ['a number literal', literal(404), 'Box404'],
    ['a boolean literal', literal(true), 'BoxTrue'],
    ['a list', { kind: 'array', items: user, text: 'User[]' }, 'BoxUserList'],
    ['a nullable type', union(user, primitive('null')), 'BoxUserOrNull'],
    ['an optional type', union(primitive('undefined'), user), 'BoxUserOrNull'],
    ['boolean spelled as its two literals', union(literal(false), literal(true)), 'BoxBoolean'],
    [
      'a nullable boolean',
      union(primitive('null'), literal(false), literal(true)),
      'BoxBooleanOrNull',
    ],
    ['a declared union', reference(declared('Status')), 'BoxStatus'],
    [
      'a nullable declared union',
      union(reference(declared('Status')), primitive('null')),
      'BoxStatusOrNull',
    ],
  ])('appends the name of %s', (_label, argument, expected) => {
    expect(nameGraphqlType(declared('Box', argument))).toBe(expected);
  });

  it.each<readonly [string, TypeArgument]>([
    ['an object without a name', { kind: 'other', text: '{ id: string; }' }],
    ['a union without a name', union(literal('a'), literal('b'))],
    ['a string literal with no word characters', literal('--')],
    ['a negative number literal', literal(-1)],
    ['null', primitive('null')],
  ])('rejects %s as a type argument and names the generic', (_label, argument) => {
    expect(() => nameGraphqlType(declared('Box', argument))).toThrow(
      `Cannot name the GraphQL type for Box<${argument.text}>: its type argument ${argument.text} has no name. Declare a named type`,
    );
  });

  it('rejects a type parameter as a type argument and says it is unresolved', () => {
    const argument: TypeArgument = { kind: 'typeParameter', text: 'T' };
    expect(() => nameGraphqlType(declared('Box', argument))).toThrow(
      'Cannot name the GraphQL type for Box<T>: its type argument T is a type parameter that is not resolved',
    );
  });

  it('gives instantiations whose names concatenate to the same text one name', () => {
    const left = declared('Pair', reference(declared('A')), reference(declared('BC')));
    const right = declared('Pair', reference(declared('AB')), reference(declared('C')));
    expect(nameGraphqlType(left)).toBe(nameGraphqlType(right));
  });
});

describe('compareTypeNames', () => {
  // The checker truncates a long spelling, so two different types can be spelled alike.
  const spelledAlike = (name: TypeName): TypeName => ({ ...name, text: 'Box<...>' });

  it('orders two types spelled alike by their type arguments', () => {
    const a = spelledAlike(declared('Box', literal('a')));
    const b = spelledAlike(declared('Box', literal('b')));
    expect([b, a].toSorted(compareTypeNames)).toEqual([a, b]);
  });

  it('orders a union type argument the same whatever order the checker listed its members in', () => {
    const a = reference(declared('A'));
    const b = reference(declared('B'));
    const c = reference(declared('C'));
    const ac = declared('Box', union(c, a));
    const bc = declared('Box', union(b, c));
    expect([bc, ac].toSorted(compareTypeNames)).toEqual([ac, bc]);
  });

  it('puts one generic before another of a longer name, as their names order', () => {
    const short = declared('Box', user);
    const long = declared('Boxes');
    expect([long, short].toSorted(compareTypeNames)).toEqual([short, long]);
  });
});
