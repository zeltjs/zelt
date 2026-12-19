import type { GraphQLOutputType } from 'graphql';
import {
  getNamedType,
  isEnumType,
  isObjectType,
  isScalarType,
  isSpecifiedScalarType,
  isUnionType,
} from 'graphql';
import { match } from 'ts-pattern';
import { readModelRefId, snapshotReference } from '../../authoring/model-ref/main';
import type { EnumMembership } from '../enum/main';

const scalarNames = {
  ID: 'ID',
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
} as const;

export type GraphqlModelScalar = keyof typeof scalarNames;

export type GraphqlOutputBase =
  | { kind: 'enum' | 'object' | 'modelRef'; readonly name: string }
  | { kind: 'customScalar'; readonly name: string }
  | { kind: 'scalar'; readonly name: GraphqlModelScalar };

export type GraphqlPrivateBase =
  | { kind: 'primitive'; readonly name: 'string' | 'number' | 'boolean' }
  | { kind: 'opaque' };

export type Value<T> = {
  readonly nullable: boolean;
  readonly undefinable: boolean;
  readonly type: T | { kind: 'array'; readonly item: Value<T> };
};

export type GraphqlOutputValue = Value<GraphqlOutputBase>;
export type GraphqlPrivateValue = Value<GraphqlPrivateBase>;
export type GraphqlModelValue = GraphqlOutputValue | GraphqlPrivateValue;

// Recursive generics can instantiate a new type at each level, escaping cycle detection.
export const MAX_LIST_DEPTH = 256;
export const descendList = (depth: number): number | undefined =>
  depth < MAX_LIST_DEPTH ? depth + 1 : undefined;

const renderType = (type: GraphqlOutputValue['type']): string => {
  if (type.kind === 'array') return `[${renderOutputValue(type.item)}]`;
  if (type.kind === 'scalar') return scalarNames[type.name];
  return type.name;
};

export const renderOutputValue = ({ type, nullable, undefinable }: GraphqlOutputValue): string =>
  renderType(type) + (nullable || undefinable ? '' : '!');

export const withinListDepth = (value: GraphqlModelValue): boolean => {
  let depth = 0;
  let current = value;
  while (current.type.kind === 'array') {
    const next = descendList(depth);
    if (next === undefined) return false;
    depth = next;
    current = current.type.item;
  }
  return true;
};

const isModelId = (value: unknown): boolean => typeof value === 'string';

const matchesPrimitive = (value: unknown, name: GraphqlModelScalar): boolean =>
  match(name)
    .with('ID', () => isModelId(value))
    .with('string', () => typeof value === 'string')
    .with('number', () => typeof value === 'number')
    .with('boolean', () => typeof value === 'boolean')
    .exhaustive();

const matchesOutputScalar = (value: unknown, name: GraphqlModelScalar): boolean =>
  matchesPrimitive(value, name) && (name !== 'number' || Number.isFinite(value));

const matchesValue = (
  value: unknown,
  descriptor: GraphqlModelValue,
  isEnumMember: EnumMembership,
): boolean => {
  if (value === null) return descriptor.nullable;
  if (value === undefined) return descriptor.undefinable;
  return match(descriptor.type)
    .with({ kind: 'enum' }, ({ name }) => isEnumMember(name, value))
    .with({ kind: 'modelRef' }, () => readModelRefId(value).kind === 'ok')
    .with({ kind: 'object' }, () => typeof value === 'object' && !Array.isArray(value))
    .with({ kind: 'customScalar' }, { kind: 'opaque' }, () => true)
    .with({ kind: 'primitive' }, ({ name }) => matchesPrimitive(value, name))
    .with({ kind: 'scalar' }, ({ name }) => matchesOutputScalar(value, name))
    .with(
      { kind: 'array' },
      ({ item }) =>
        Array.isArray(value) &&
        Array.from(value).every((entry: unknown) => matchesValue(entry, item, isEnumMember)),
    )
    .exhaustive();
};

export const outputBase = <T extends GraphqlOutputBase | GraphqlPrivateBase>(
  value: Value<T>,
): T => {
  let leaf = value.type;
  while (leaf.kind === 'array') leaf = leaf.item.type;
  return leaf;
};

const snapshotReferences = (value: unknown, descriptor: GraphqlModelValue): unknown => {
  const { type } = descriptor;
  if (type.kind !== 'array') return snapshotReference(value);
  return Array.isArray(value)
    ? value.map((item: unknown) => snapshotReferences(item, type.item))
    : value;
};

export type Supplied = { readonly value: unknown; readonly valid: boolean };

export const captureValue = (
  raw: unknown,
  descriptor: GraphqlModelValue,
  isEnumMember: EnumMembership,
): Supplied | undefined => {
  if (outputBase<GraphqlOutputBase | GraphqlPrivateBase>(descriptor).kind === 'modelRef') {
    const value = snapshotReferences(raw, descriptor);
    // Output completion reports each bad list item at its own path. A dependency needs the entire value.
    return { value, valid: matchesValue(value, descriptor, isEnumMember) };
  }
  return matchesValue(raw, descriptor, isEnumMember) ? { value: raw, valid: true } : undefined;
};

export const matchesOutputType = (
  value: GraphqlOutputValue,
  field: GraphQLOutputType,
  isModel: boolean,
): boolean => {
  const leaf = outputBase(value);
  const named = getNamedType(field);
  return match(leaf)
    .with({ kind: 'scalar' }, ({ name }) => isScalarType(named) && scalarNames[name] === named.name)
    .with({ kind: 'customScalar' }, () => isScalarType(named) && !isSpecifiedScalarType(named))
    .with({ kind: 'enum' }, () => isEnumType(named))
    .with({ kind: 'modelRef' }, () => isObjectType(named) && isModel)
    .with({ kind: 'object' }, () => !isModel && (isObjectType(named) || isUnionType(named)))
    .exhaustive();
};
