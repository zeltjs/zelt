import { match, P } from 'ts-pattern';
import type { GraphqlModelValue } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import type { Result } from './graphql-model-read.lib';
import { map, ok } from './graphql-model-read.lib';
import { readScalarBrand } from './graphql-scalar-brand.lib';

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
  if (seen.has(type)) return ok({ kind: 'opaque' });
  const split = withoutNullish(type, reader);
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

const brandedNames = (value: GraphqlModelValue, withId: boolean): readonly string[] =>
  match(value)
    .returnType<readonly string[]>()
    .with({ kind: 'customScalar' }, ({ name }) => [name])
    .with({ kind: 'scalar', name: 'ID' }, () => (withId ? ['ID'] : []))
    .with({ kind: P.union('nullable', 'optional') }, ({ inner }) => brandedNames(inner, withId))
    .with({ kind: 'array' }, ({ item }) => brandedNames(item, withId))
    .otherwise(() => []);

/** Custom scalar names a value uses, so the schema can declare them. */
export const customScalarNames = (value: GraphqlModelValue): readonly string[] =>
  brandedNames(value, false);

/** Every scalar a value is branded with, `ID` included. */
export const scalarNames = (value: GraphqlModelValue): readonly string[] =>
  brandedNames(value, true);
