import type { GraphqlModelValue } from '../../../../runtime/model.types';
import { readScalarBrand } from '../../scalar/main';
import type { ModelTypeReader } from '../typescript/main';
import { arrayElement, withoutNullish } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { map, ok } from '../typescript/read.types';

type Type = import('typescript').Type;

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

const nonNullValue = (
  type: Type,
  reader: ModelTypeReader,
  seen: ReadonlySet<Type>,
): Result<GraphqlModelValue> => {
  const brand = readScalarBrand(type, reader);
  if (brand.kind === 'rejected') return brand;
  if (brand.kind === 'ok') {
    return ok(
      brand.value.kind === 'id'
        ? { kind: 'scalar', name: 'ID' }
        : { kind: 'customScalar', name: brand.value.name },
    );
  }
  const element = arrayElement(type, reader);
  if (element) {
    return map(readModelValue(element, reader, new Set([...seen, type])), (item) => ({
      kind: 'array',
      item,
    }));
  }
  if (isBooleanUnion(type, reader)) return ok({ kind: 'scalar', name: 'boolean' });
  return ok(type.isUnion() ? { kind: 'opaque' } : scalarValue(type, reader));
};

/**
 * The value a model property declares: `ID`, branded custom scalars, `string`, `number`,
 * `boolean`, their arrays and nullable forms. Anything else is opaque, which only private (`$`)
 * properties may hold. A scalar brand that cannot be read is rejected, never read as its base type.
 */
export const readModelValue = (
  type: Type,
  reader: ModelTypeReader,
  seen: ReadonlySet<Type> = new Set(),
): Result<GraphqlModelValue> => {
  // A recursive array type (`type Loop = Loop[]`) has no GraphQL list depth to read.
  const split = withoutNullish(type, reader);
  if (seen.has(split.type)) return ok({ kind: 'opaque' });
  return map(nonNullValue(split.type, reader, seen), (value) => {
    const nullable: GraphqlModelValue = split.nullable ? { kind: 'nullable', inner: value } : value;
    return split.undefinable ? { kind: 'optional', inner: nullable } : nullable;
  });
};

export const isPublicValue = (value: GraphqlModelValue): boolean =>
  value.kind === 'scalar' ||
  value.kind === 'customScalar' ||
  ((value.kind === 'nullable' || value.kind === 'optional') && isPublicValue(value.inner)) ||
  (value.kind === 'array' && isPublicValue(value.item));
