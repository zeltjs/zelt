import type { ModelTypeReader } from '../model/typescript/main';
import { arrayElement, awaited } from '../model/typescript/main';
import type { Result } from '../model/typescript/read.types';
import { map, ok, rejected } from '../model/typescript/read.types';
import type { ScalarBrand } from '../scalar/main';
import { readScalarBrand } from '../scalar/main';
import type { GraphqlOutputTypeInfo } from './codegen';

type Type = import('typescript').Type;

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
): GraphqlOutputTypeInfo => {
  const types = inner.kind === 'union' ? [...inner.types] : [inner];
  if (members.some((t) => t.flags & reader.ts.TypeFlags.Null)) types.push(NULL);
  if (members.some((t) => t.flags & reader.ts.TypeFlags.Undefined))
    types.push({ kind: 'primitive', type: 'undefined' });
  return inner.kind === 'union' ? { ...inner, types } : { kind: 'union', types };
};

// A primitive carrying a non-GraphQL brand (`string & { __brand: 'UserId' }`) is still that primitive.
const primitive = (type: Type, reader: ModelTypeReader): GraphqlOutputTypeInfo | undefined => {
  const { TypeFlags } = reader.ts;
  const intersection = type.isIntersection();
  const members = intersection ? type.types : [type];
  const stringFlags = intersection ? TypeFlags.StringLike : TypeFlags.String;
  const numberFlags = intersection ? TypeFlags.NumberLike : TypeFlags.Number;
  if (members.some((member) => Boolean(member.flags & stringFlags)))
    return { kind: 'primitive', type: 'string' };
  if (members.some((member) => Boolean(member.flags & numberFlags)))
    return { kind: 'primitive', type: 'number' };
  if (members.some((member) => Boolean(member.flags & TypeFlags.Boolean)))
    return { kind: 'primitive', type: 'boolean' };
  return undefined;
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
  path: ReadonlySet<Type> = new Set(),
): Result<GraphqlOutputTypeInfo> => {
  if (path.has(type)) return rejected(`recursive output type ${reader.checker.typeToString(type)}`);
  const next = new Set([...path, type]);
  const resolved = awaited(type, reader);
  if (resolved !== type) return readOutput(resolved, reader, next);
  return type.isUnion() && type.types.some((member) => isNullish(member, reader))
    ? readNullable(type, type.types, reader, next)
    : readValue(type, reader, next);
};

const readNullable = (
  type: Type,
  members: readonly Type[],
  reader: ModelTypeReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  if (members.every((member) => isNullish(member, reader))) return ok(NULL);
  const inner = readOutput(reader.checker.getNonNullableType(type), reader, path);
  // Removing null builds a new union type without the alias that named it (`type Pet = Cat | Dog | null`).
  // A generic alias (`Maybe<Pet>`) wraps the union rather than naming it.
  const alias = type.aliasTypeArguments?.length ? undefined : type.aliasSymbol?.name;
  return map(inner, (value) =>
    withNullish(
      value.kind === 'graphqlNamedUnion' && alias ? { ...value, name: alias } : value,
      members,
      reader,
    ),
  );
};

const toScalar = (brand: ScalarBrand): GraphqlOutputTypeInfo => ({
  kind: 'graphqlScalar',
  name: brand.kind === 'id' ? 'ID' : brand.name,
});

const readValue = (
  type: Type,
  reader: ModelTypeReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const brand = readScalarBrand(type, reader);
  if (brand.kind !== 'absent') return map(brand, toScalar);
  const flat = primitive(type, reader) ?? literal(type, reader);
  if (flat) return ok(flat);
  if (type.isUnion()) return readUnion(type, type.types, reader, path);
  const element = arrayElement(type, reader);
  if (element) {
    return map(readOutput(element, reader, path), (items) => ({ kind: 'array', items }));
  }
  return readObject(type, reader, path);
};

const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

// Members are sorted by name: the checker orders union members by internal type id, which is
// not stable across programs.
const readUnion = (
  type: Type,
  members: readonly Type[],
  reader: ModelTypeReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const read = all(
    members.map((member) =>
      map(readOutput(member, reader, path), (value) => ({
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
  const repeated = named.find((member, index) =>
    named.slice(index + 1).some((other) => other.name === member.name),
  );
  // Two distinct types with one name (`A.Left | B.Left`) would merge into one GraphQL object.
  if (repeated) return rejected(`union ${name} has two members named ${repeated.name}`);
  return ok({ kind: 'graphqlNamedUnion', name, nullable: false, members: [...named].sort(byName) });
};

const isObjectLike = (type: Type, reader: ModelTypeReader): boolean => {
  const { TypeFlags } = reader.ts;
  if (type.isIntersection()) return type.types.every((member) => isObjectLike(member, reader));
  return Boolean(type.flags & TypeFlags.Object);
};

const readObject = (
  type: Type,
  reader: ModelTypeReader,
  path: ReadonlySet<Type>,
): Result<GraphqlOutputTypeInfo> => {
  const { checker, ts } = reader;
  // Symbol-keyed members (`__@iterator@12`) are not GraphQL fields.
  const symbols = checker
    .getPropertiesOfType(type)
    .filter((symbol) => !symbol.name.startsWith('__@'));
  if (!isObjectLike(type, reader) || symbols.length === 0) {
    return rejected(`unsupported output type ${checker.typeToString(type)}`);
  }
  const properties = all(
    symbols.map((symbol) => {
      const value = readOutput(checker.getTypeOfSymbol(symbol), reader, path);
      if (value.kind === 'rejected') return rejected(`${symbol.name}: ${value.reason}`);
      return ok({
        name: symbol.name,
        type: value.value,
        optional: Boolean(symbol.flags & ts.SymbolFlags.Optional),
      });
    }),
  );
  return map(properties, (values) => ({ kind: 'object', properties: values }));
};

const isNullishTsType = (type: Type, ts: typeof import('typescript')): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

// Unwraps with the checker, as the output reader does, so `PromiseLike<T>` and aliased promises
// name `T` rather than the promise type.
const unwrapPromiseType = (type: Type, checker: import('typescript').TypeChecker): Type =>
  checker.getAwaitedType(type) ?? type;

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

const getOwnTypeName = (type: Type): string | undefined => {
  const aliasName = type.aliasSymbol?.getName();
  if (aliasName) return aliasName;

  const symbolName = type.getSymbol()?.getName();
  return symbolName && symbolName !== '__type' ? symbolName : undefined;
};

export const getNamedTypeFromTsType = (
  type: Type,
  checker: import('typescript').TypeChecker,
  ts: typeof import('typescript'),
  seen: ReadonlySet<Type> = new Set(),
): string | undefined => {
  // A recursive array type (`type Loop = Loop[]`) would otherwise be unwrapped forever.
  if (seen.has(type)) return undefined;
  const unwrapped = unwrapPromiseType(type, checker);

  if (unwrapped.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(
      unwrapped.types,
      checker,
      ts,
      new Set([...seen, type]),
    );
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(unwrapped)) {
    const itemType = checker.getIndexTypeOfType(unwrapped, ts.IndexKind.Number);
    return itemType
      ? getNamedTypeFromTsType(itemType, checker, ts, new Set([...seen, type]))
      : undefined;
  }

  return getOwnTypeName(unwrapped);
};
