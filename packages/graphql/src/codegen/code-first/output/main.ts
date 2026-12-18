import { MISPLACED_MODEL_REF, readReferenceTarget } from '../model/reference/main';
import type { ModelTypeReader } from '../model/typescript/main';
import {
  arrayElement,
  isLibSymbol,
  isPromiseLike,
  isPublicProperty,
} from '../model/typescript/main';
import type { Result } from '../model/typescript/read.types';
import { map, ok, rejected } from '../model/typescript/read.types';
import type { ScalarBrand } from '../scalar/main';
import { readScalarBrand } from '../scalar/main';
import type { GraphqlOutputTypeInfo } from './codegen';

type Type = import('typescript').Type;
export type OutputCache = Map<object, GraphqlOutputTypeInfo>;
type OutputReader = ModelTypeReader & { readonly cache: OutputCache };

const NULL: GraphqlOutputTypeInfo = { kind: 'primitive', type: 'null' };
const ANONYMOUS_SYMBOLS = new Set(['__type', '__object']);

const all = <T>(results: readonly Result<T>[]): Result<readonly T[]> => {
  const failed = results.find((result) => result.kind === 'rejected');
  if (failed) return failed;
  return ok(results.flatMap((result) => (result.kind === 'ok' ? [result.value] : [])));
};

const ownName = (type: Type): string | undefined => {
  const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
  return name === undefined || ANONYMOUS_SYMBOLS.has(name) ? undefined : name;
};

const typeName = (type: Type, reader: ModelTypeReader): string =>
  ownName(type) ?? reader.checker.typeToString(type);

const isNullish = (type: Type, reader: ModelTypeReader): boolean =>
  Boolean(type.flags & (reader.ts.TypeFlags.Null | reader.ts.TypeFlags.Undefined));

const withNullish = (
  inner: GraphqlOutputTypeInfo,
  members: readonly Type[],
  reader: ModelTypeReader,
  alias: string | undefined,
): GraphqlOutputTypeInfo => {
  const types = inner.kind === 'union' ? [...inner.types] : [inner];
  if (members.some((t) => t.flags & reader.ts.TypeFlags.Null)) types.push(NULL);
  if (members.some((t) => t.flags & reader.ts.TypeFlags.Undefined))
    types.push({ kind: 'primitive', type: 'undefined' });
  const name = alias ?? (inner.kind === 'union' ? inner.name : undefined);
  return { kind: 'union', types, ...(name && { name }) };
};

// A primitive carrying a non-GraphQL brand (`string & { __brand: 'UserId' }`) is still that primitive.
export const primitiveName = (
  type: Type,
  reader: ModelTypeReader,
): 'string' | 'number' | 'boolean' | undefined => {
  const { TypeFlags } = reader.ts;
  const intersection = type.isIntersection();
  const members = intersection ? type.types : [type];
  const stringFlags = intersection ? TypeFlags.StringLike : TypeFlags.String;
  const numberFlags = intersection ? TypeFlags.NumberLike : TypeFlags.Number;
  if (members.some((member) => Boolean(member.flags & stringFlags))) return 'string';
  if (members.some((member) => Boolean(member.flags & numberFlags))) return 'number';
  if (members.some((member) => Boolean(member.flags & TypeFlags.Boolean))) return 'boolean';
  return undefined;
};

const primitive = (type: Type, reader: ModelTypeReader): GraphqlOutputTypeInfo | undefined => {
  const name = primitiveName(type, reader);
  return name ? { kind: 'primitive', type: name } : literal(type, reader);
};

const literal = (type: Type, reader: ModelTypeReader): GraphqlOutputTypeInfo | undefined => {
  if (type.isStringLiteral() || type.isNumberLiteral())
    return { kind: 'literal', value: type.value };
  if (type.flags & reader.ts.TypeFlags.BooleanLiteral) {
    return { kind: 'literal', value: reader.checker.typeToString(type) === 'true' };
  }
  return undefined;
};

/**
 * Reads a GraphQL output, from the checker's type only.
 * Every position (Promise, nullable, list, object property, union member) is read from its own
 * resolved type, so a scalar brand is found however the type was written.
 */
export const readOutput = (
  type: Type,
  reader: ModelTypeReader,
  cache: OutputCache,
): Result<GraphqlOutputTypeInfo> => readType(type, { ...reader, cache }, new Set());

const readType = (
  type: Type,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const cached = reader.cache.get(type);
  if (cached) return ok(cached);
  if (path.has(type)) return rejected(`recursive output type ${reader.checker.typeToString(type)}`);
  const next = new Set([...path, type]);
  if (isPromiseLike(type, reader))
    return rejected('Promise is only allowed as the outer resolver return type');
  return type.isUnion() && type.types.some((member) => isNullish(member, reader))
    ? readNullable(type, type.types, reader, next)
    : readValue(type, reader, next);
};

const readNullable = (
  type: Type,
  members: readonly Type[],
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  if (members.every((member) => isNullish(member, reader))) return ok(NULL);
  const alias = type.aliasTypeArguments?.length ? undefined : type.aliasSymbol?.name;
  const inner = readType(reader.checker.getNonNullableType(type), reader, path);
  return map(inner, (value) =>
    withNullish(
      value.kind === 'graphqlNamedUnion' && alias ? { ...value, name: alias } : value,
      members,
      reader,
      alias,
    ),
  );
};

const toScalar = (brand: ScalarBrand): GraphqlOutputTypeInfo => ({
  kind: 'graphqlScalar',
  name: brand.kind === 'id' ? 'ID' : brand.name,
});

const readValue = (
  type: Type,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const reference = readReferenceTarget(type, reader);
  if (reference.kind === 'rejected') return reference;
  if (reference.kind === 'ok') return rejected(MISPLACED_MODEL_REF);
  const brand = readScalarBrand(type, reader);
  if (brand.kind !== 'absent') return map(brand, toScalar);
  const flat = primitive(type, reader);
  if (flat) return ok(flat);
  if (type.isUnion()) return readUnion(type, type.types, reader, path);
  const element = arrayElement(type, reader);
  if (element) {
    return map(readType(element, reader, path), (items) => ({ kind: 'array', items }));
  }
  return readObject(type, reader);
};

const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

// Members are sorted by name: the checker orders union members by internal type id, which is
// not stable across programs.
const readUnion = (
  type: Type,
  members: readonly Type[],
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const read = all(
    members.map((member) =>
      map(readType(member, reader, path), (value) => ({
        source: member,
        name: typeName(member, reader),
        type: value,
      })),
    ),
  );
  if (read.kind === 'rejected') return read;
  const named = read.value;
  if (!named.every((member) => member.type.kind === 'object')) {
    return ok({
      kind: 'union',
      ...(type.aliasSymbol && { name: type.aliasSymbol.name }),
      types: named.map((member) => member.type),
    });
  }
  const name = typeName(type, reader);
  return ok({ kind: 'graphqlNamedUnion', name, nullable: false, members: [...named].sort(byName) });
};

const isObjectLike = (type: Type, reader: ModelTypeReader): boolean => {
  const { TypeFlags } = reader.ts;
  if (type.isIntersection()) return type.types.every((member) => isObjectLike(member, reader));
  return Boolean(type.flags & TypeFlags.Object);
};

const readObject = (type: Type, reader: OutputReader): Result<GraphqlOutputTypeInfo> => {
  const { checker, ts } = reader;
  // Symbol-keyed members (`__@iterator@12`) are not GraphQL fields.
  const symbols = checker
    .getPropertiesOfType(type)
    .filter((symbol) => !symbol.name.startsWith('__@') && isPublicProperty(symbol, reader));
  if (!isObjectLike(type, reader) || symbols.length === 0) {
    return rejected(`unsupported output type ${checker.typeToString(type)}`);
  }
  const properties: { name: string; type: GraphqlOutputTypeInfo; optional: boolean }[] = [];
  const name = getOwnTypeName(type);
  const object: GraphqlOutputTypeInfo = {
    kind: 'object',
    source: type,
    properties,
    ...(name && { name }),
  };
  // Back-edges and sibling fields must refer to the same definition while it is being read.
  reader.cache.set(type, object);
  for (const symbol of symbols) {
    const value = readType(checker.getTypeOfSymbol(symbol), reader, new Set());
    if (value.kind === 'rejected') return rejected(`${symbol.name}: ${value.reason}`);
    properties.push({
      name: symbol.name,
      type: value.value,
      optional: Boolean(symbol.flags & ts.SymbolFlags.Optional),
    });
  }
  return ok(object);
};

const isNullishTsType = (type: Type, ts: typeof import('typescript')): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

const getNamedTypeFromUnion = (
  members: readonly Type[],
  checker: import('typescript').TypeChecker,
  ts: typeof import('typescript'),
  seen: ReadonlySet<Type>,
): string | undefined => {
  for (const member of members) {
    if (isNullishTsType(member, ts)) continue;
    const name = getNamedTypeFromTsType(member, checker, ts, seen);
    if (name) return name;
  }
  return undefined;
};

const getOwnTypeName = (type: Type): string | undefined =>
  isLibSymbol(type.aliasSymbol, 'Pick') ? undefined : ownName(type);

export const getNamedTypeFromTsType = (
  type: Type,
  checker: import('typescript').TypeChecker,
  ts: typeof import('typescript'),
  seen: ReadonlySet<Type> = new Set(),
): string | undefined => {
  // Recursive arrays can lead back to the same type before a name is found.
  if (seen.has(type)) return undefined;

  if (type.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(type.types, checker, ts, new Set([...seen, type]));
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(type)) {
    const itemType = checker.getIndexTypeOfType(type, ts.IndexKind.Number);
    return itemType
      ? getNamedTypeFromTsType(itemType, checker, ts, new Set([...seen, type]))
      : undefined;
  }

  return getOwnTypeName(type);
};
