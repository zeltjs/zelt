import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import { descendList, MAX_LIST_DEPTH } from '../../../runtime/value/main';
import type { GraphqlBaseOutput, GraphqlOutput } from './output.types';

type PrimitiveName = 'string' | 'number' | 'boolean';

const isNullish = (type: TypeInfo): boolean =>
  type.kind === 'primitive' && (type.type === 'null' || type.type === 'undefined');

const scalar = (name: PrimitiveName): GraphqlBaseOutput => ({ kind: 'scalar', name });

/**
 * Adapts inspected type information to a GraphQL output with the rules of the TypeScript
 * reader: only the outer type may be a Promise, nullability is split off first and the base type
 * is decided from the rest alone.
 * @throws {Error}
 */
export const fromTypeInfo = (type: TypeInfo): GraphqlOutput =>
  readInfo(type.kind === 'promise' ? type.inner : type, 0);

/** @throws {Error} */
const readInfo = (type: TypeInfo, depth: number): GraphqlOutput => {
  if (type.kind !== 'union')
    return { type: base(type, depth), nullable: false, undefinable: false };
  const rest = type.types.filter((member) => !isNullish(member));
  const [only] = rest;
  const inner =
    only && rest.length === 1
      ? readInfo(only, depth)
      : { type: base({ ...type, types: rest }, depth), nullable: false, undefinable: false };
  return {
    type: inner.type,
    nullable: inner.nullable || includes(type.types, 'null'),
    undefinable: inner.undefinable || includes(type.types, 'undefined'),
  };
};

const includes = (types: readonly TypeInfo[], name: 'null' | 'undefined'): boolean =>
  types.some((member) => member.kind === 'primitive' && member.type === name);

const literalScalar = (value: string | number | boolean): GraphqlBaseOutput => {
  if (typeof value === 'string') return scalar('string');
  return scalar(typeof value === 'number' ? 'number' : 'boolean');
};

/** @throws {Error} */
const literalUnion = (t: Extract<TypeInfo, { kind: 'union' }>): GraphqlBaseOutput => {
  if (
    t.types.length &&
    t.types.every((member) => member.kind === 'literal' && typeof member.value === 'boolean')
  )
    return scalar('boolean');
  const values = t.types.map((member) =>
    member.kind === 'literal' && typeof member.value === 'string' ? member.value : undefined,
  );
  if (values.length === 0) throw new Error('Bare null GraphQL output type is not supported');
  if (!values.every((value) => value !== undefined))
    throw new Error('GraphQL output union support is limited to nullable values and string enums');
  return { kind: 'enum', source: t, name: undefined, values };
};

/** @throws {Error} */
const base = (type: TypeInfo, depth: number): GraphqlOutput['type'] =>
  match(type)
    .returnType<GraphqlOutput['type']>()
    .with({ kind: 'primitive' }, (t) => {
      if (t.type === 'null' || t.type === 'undefined')
        throw new Error(`Bare ${t.type} GraphQL output type is not supported`);
      return scalar(t.type);
    })
    .with({ kind: 'literal' }, (t) => literalScalar(t.value))
    .with({ kind: 'array' }, (t) => {
      const next = descendList(depth);
      if (next === undefined) throw new Error(`output exceeds ${MAX_LIST_DEPTH} nested lists`);
      return { kind: 'array', item: readInfo(t.items, next) };
    })
    .with({ kind: 'object' }, (t) => ({
      kind: 'object',
      name: undefined,
      source: t,
      fields: t.properties.map((property) => {
        const value = readInfo(property.type, 0);
        return {
          name: property.name,
          type: property.optional ? { ...value, undefinable: true } : value,
        };
      }),
      typename: undefined,
    }))
    .with({ kind: 'union' }, literalUnion)
    .with({ kind: 'named' }, { kind: 'ref' }, (t) => ({ kind: 'ref', name: t.name }))
    .with({ kind: 'promise' }, () => {
      throw new Error('Promise is only allowed as the outer resolver return type');
    })
    .with({ kind: 'unknown' }, () => {
      throw new Error('Unsupported GraphQL unknown output type');
    })
    .exhaustive();
