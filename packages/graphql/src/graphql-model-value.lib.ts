import type { GraphqlModelValue } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import type { ScalarShape } from './graphql-output-scalar.lib';

type Type = import('typescript').Type;

// Recognize the optional ID marker before interpreting any underlying primitive brand.
const isGraphqlId = (type: Type, reader: ModelTypeReader): boolean => {
  const { checker } = reader;
  const brand = checker.getPropertyOfType(type, '__zeltGraphqlScalar');
  if (!brand || !checker.isTypeAssignableTo(type, checker.getStringType())) return false;
  const value = checker.getNonNullableType(checker.getTypeOfSymbol(brand));
  return value.isStringLiteral() && value.value === 'ID';
};

const scalarValue = (type: Type, reader: ModelTypeReader): GraphqlModelValue => {
  const { flags } = type;
  const { TypeFlags } = reader.ts;
  if (flags & TypeFlags.BooleanLike) return { kind: 'scalar', name: 'boolean' };
  if (flags & TypeFlags.StringLike) return { kind: 'scalar', name: 'string' };
  if (flags & TypeFlags.NumberLike) return { kind: 'scalar', name: 'number' };
  if (type.isIntersection()) {
    if (type.types.some((member) => Boolean(member.flags & TypeFlags.StringLike)))
      return { kind: 'scalar', name: 'string' };
    if (type.types.some((member) => Boolean(member.flags & TypeFlags.NumberLike)))
      return { kind: 'scalar', name: 'number' };
  }
  return { kind: 'opaque' };
};

const isBooleanUnion = (type: Type, reader: ModelTypeReader): boolean =>
  type.isUnion() &&
  type.types.every((member) => Boolean(member.flags & reader.ts.TypeFlags.BooleanLike));

const nonNullValue = (type: Type, reader: ModelTypeReader): GraphqlModelValue => {
  if (isGraphqlId(type, reader)) return { kind: 'scalar', name: 'ID' };
  const element = arrayElement(type, reader);
  if (element) return { kind: 'array', item: readModelValue(element, reader) };
  if (isBooleanUnion(type, reader)) return { kind: 'scalar', name: 'boolean' };
  return type.isUnion() ? { kind: 'opaque' } : scalarValue(type, reader);
};

const wrapNullish = (
  value: GraphqlModelValue,
  { nullable, undefinable }: { readonly nullable: boolean; readonly undefinable: boolean },
): GraphqlModelValue => {
  const inner: GraphqlModelValue = nullable ? { kind: 'nullable', inner: value } : value;
  return undefinable ? { kind: 'optional', inner } : inner;
};

export const customScalarValue = (name: string, shape: ScalarShape): GraphqlModelValue =>
  wrapNullish(
    shape.item
      ? { kind: 'array', item: customScalarValue(name, shape.item) }
      : { kind: 'customScalar', name },
    shape,
  );

export const readModelValue = (type: Type, reader: ModelTypeReader): GraphqlModelValue => {
  const split = withoutNullish(type, reader);
  return wrapNullish(nonNullValue(split.type, reader), split);
};

export const isPublicValue = (value: GraphqlModelValue): boolean =>
  value.kind === 'scalar' ||
  value.kind === 'customScalar' ||
  ((value.kind === 'nullable' || value.kind === 'optional') && isPublicValue(value.inner)) ||
  (value.kind === 'array' && isPublicValue(value.item));
