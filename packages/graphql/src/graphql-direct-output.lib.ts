import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, awaited } from './graphql-model-checker.lib';
import type { Result } from './graphql-model-read.lib';
import { map, ok, rejected } from './graphql-model-read.lib';
import type { ScalarBrand } from './graphql-scalar-brand.lib';
import { readScalarBrand } from './graphql-scalar-brand.lib';
import type { GraphqlOutputTypeInfo } from './type-to-graphql.lib';

type Type = import('typescript').Type;

const MAX_DEPTH = 10;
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

const withNull = (inner: GraphqlOutputTypeInfo): GraphqlOutputTypeInfo => {
  if (inner.kind === 'graphqlNamedUnion') return { ...inner, nullable: true };
  if (inner.kind === 'union') return { kind: 'union', types: [...inner.types, NULL] };
  return { kind: 'union', types: [inner, NULL] };
};

// A primitive carrying a non-GraphQL brand (`string & { __brand: 'UserId' }`) is still that primitive.
const primitive = (type: Type, reader: ModelTypeReader): GraphqlOutputTypeInfo | undefined => {
  const { TypeFlags } = reader.ts;
  const members = type.isIntersection() ? type.types : [type];
  if (members.some((member) => Boolean(member.flags & TypeFlags.String)))
    return { kind: 'primitive', type: 'string' };
  if (members.some((member) => Boolean(member.flags & TypeFlags.Number)))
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
 * Reads the GraphQL output a resolver method returns, from the checker's type only.
 * Every position (Promise, nullable, list, object property, union member) is read from its own
 * resolved type, so a scalar brand is found however the type was written.
 */
export const readDirectOutput = (
  type: Type,
  reader: ModelTypeReader,
  depth = 0,
): Result<GraphqlOutputTypeInfo> => {
  if (depth > MAX_DEPTH) {
    return rejected(`type is nested too deeply: ${reader.checker.typeToString(type)}`);
  }
  const resolved = awaited(type, reader);
  if (resolved !== type) return readDirectOutput(resolved, reader, depth);
  return type.isUnion() && type.types.some((member) => isNullish(member, reader))
    ? readNullable(type, type.types, reader, depth)
    : readValue(type, reader, depth);
};

const readNullable = (
  type: Type,
  members: readonly Type[],
  reader: ModelTypeReader,
  depth: number,
): Result<GraphqlOutputTypeInfo> => {
  if (members.every((member) => isNullish(member, reader))) return ok(NULL);
  const inner = readDirectOutput(reader.checker.getNonNullableType(type), reader, depth);
  // Removing null builds a new union type without the alias that named it (`type Pet = Cat | Dog | null`).
  // A generic alias (`Maybe<Pet>`) wraps the union rather than naming it.
  const alias = type.aliasTypeArguments?.length ? undefined : type.aliasSymbol?.name;
  return map(inner, (value) =>
    withNull(value.kind === 'graphqlNamedUnion' && alias ? { ...value, name: alias } : value),
  );
};

const toScalar = (brand: ScalarBrand): GraphqlOutputTypeInfo => ({
  kind: 'graphqlScalar',
  name: brand.kind === 'id' ? 'ID' : brand.name,
});

const readValue = (
  type: Type,
  reader: ModelTypeReader,
  depth: number,
): Result<GraphqlOutputTypeInfo> => {
  const brand = readScalarBrand(type, reader);
  if (brand.kind !== 'absent') return map(brand, toScalar);
  const flat = primitive(type, reader) ?? literal(type, reader);
  if (flat) return ok(flat);
  if (type.isUnion()) return readUnion(type, type.types, reader, depth);
  const element = arrayElement(type, reader);
  if (element) {
    return map(readDirectOutput(element, reader, depth + 1), (items) => ({ kind: 'array', items }));
  }
  return readObject(type, reader, depth);
};

const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

// Members are sorted by name: the checker orders union members by internal type id, which is
// not stable across programs.
const readUnion = (
  type: Type,
  members: readonly Type[],
  reader: ModelTypeReader,
  depth: number,
): Result<GraphqlOutputTypeInfo> => {
  const read = all(
    members.map((member) =>
      map(readDirectOutput(member, reader, depth + 1), (value) => ({
        name: typeName(member, reader),
        type: value,
      })),
    ),
  );
  if (read.kind === 'rejected') return read;
  const named = read.value;
  if (!named.every((member) => member.type.kind === 'object')) {
    return ok({ kind: 'union', types: named.map((member) => member.type) });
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
  depth: number,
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
      const value = readDirectOutput(checker.getTypeOfSymbol(symbol), reader, depth + 1);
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
