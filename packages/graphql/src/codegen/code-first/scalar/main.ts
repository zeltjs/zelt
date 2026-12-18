import { GQL_SCALAR_BRAND_PROPERTY, isCustomScalarName } from '../../../authoring/scalar/main';
import type { ModelTypeReader } from '../model/typescript/main';
import type { Read } from '../model/typescript/read.types';
import { absent, ok, rejected } from '../model/typescript/read.types';

type Type = import('typescript').Type;

/** The GraphQL scalar a type is branded with (see `GqlScalarBrand`). */
export type ScalarBrand = { kind: 'id' } | { kind: 'custom'; readonly name: string };

const brandName = (member: Type, reader: ModelTypeReader): Read<string> => {
  const property = reader.checker.getPropertyOfType(member, GQL_SCALAR_BRAND_PROPERTY);
  if (!property) return absent;
  const value = reader.checker.getNonNullableType(reader.checker.getTypeOfSymbol(property));
  return value.isStringLiteral()
    ? ok(value.value)
    : rejected(
        `scalar brand must be one string literal; got ${reader.checker.typeToString(value)}`,
      );
};

const toBrand = (type: Type, name: string, reader: ModelTypeReader): Read<ScalarBrand> => {
  if (name === 'ID') {
    return reader.checker.isTypeAssignableTo(type, reader.checker.getStringType())
      ? ok({ kind: 'id' })
      : rejected('ID must be a string');
  }
  if (!isCustomScalarName(name)) {
    return rejected(`invalid GraphQL scalar name ${name}`);
  }
  return ok({ kind: 'custom', name });
};

/**
 * Reads the scalar brand of a non-nullish value type. Every member of a union must carry the same
 * brand (boolean and `unknown` outputs are unions); mixing branded and plain members is rejected.
 * Callers must check this before reading arrays, primitives or objects, because a branded output
 * can itself be any of those.
 */
export const readScalarBrand = (type: Type, reader: ModelTypeReader): Read<ScalarBrand> => {
  const reads = (type.isUnion() ? type.types : [type]).map((member) => brandName(member, reader));
  const invalid = reads.find((read) => read.kind === 'rejected');
  if (invalid) return invalid;
  const names = new Set(reads.flatMap((read) => (read.kind === 'ok' ? [read.value] : [])));
  if (names.size === 0) return absent;
  if (reads.some((read) => read.kind === 'absent')) {
    return rejected(`mixes scalar ${[...names].join(', ')} with other values`);
  }
  const [name] = names;
  if (names.size > 1 || name === undefined) {
    return rejected(`mixes scalars ${[...names].join(', ')}`);
  }
  return toBrand(type, name, reader);
};
