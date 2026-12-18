import { MISPLACED_MODEL_REF, readReferenceTarget } from '../model/reference/main';
import type { ModelTypeReader } from '../model/typescript/main';
import {
  arrayElement,
  builtInName,
  declaredName,
  isOutputMember,
  isPromiseLike,
  withoutNullish,
} from '../model/typescript/main';
import type { Result } from '../model/typescript/read.types';
import { map, ok, rejected } from '../model/typescript/read.types';
import type { ScalarBrand } from '../scalar/main';
import { readScalarBrand } from '../scalar/main';
import { acceptNullish, nullishAccepts } from './nullable.lib';
import type {
  GraphqlBaseOutput,
  GraphqlField,
  GraphqlObjectOutput,
  GraphqlOutput,
  GraphqlTypenameTag,
  GraphqlUnionMember,
} from './output.types';
import type { BaseSite, Site } from './site.lib';
import { elementSite, inspectSite, propertySite, resultSite } from './site.lib';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;

// Generics can produce a new object type at every level (`Grow<T> = { next: Grow<T[]> }`), so
// reuse alone does not terminate. Real schemas define far fewer distinct objects than this.
export const MAX_OBJECT_TYPES = 10_000;

// The checker can share a type between occurrences with different public declarations.
export type OutputCache = {
  readonly types: Map<Type, Map<object, GraphqlBaseOutput>>;
  objectCount: number;
};

export const createOutputCache = (): OutputCache => ({ types: new Map(), objectCount: 0 });

type PendingObject = {
  readonly owner: BaseSite;
  readonly label: string;
  readonly symbols: readonly Symbol[];
  readonly fields: GraphqlField[];
};

type OutputReader = ModelTypeReader & {
  readonly cache: OutputCache;
  readonly pending: PendingObject[];
};

/** For diagnostics only: schema names come from `declaredName` or the field position. */
const typeName = (type: Type, reader: ModelTypeReader): string =>
  declaredName(type) ?? reader.checker.typeToString(type);

type PrimitiveName = 'string' | 'number' | 'boolean';

const primitiveOf = (type: Type, reader: ModelTypeReader): PrimitiveName | undefined => {
  const { TypeFlags } = reader.ts;
  if (type.flags & TypeFlags.StringLike) return 'string';
  if (type.flags & TypeFlags.NumberLike) return 'number';
  return type.flags & TypeFlags.BooleanLike ? 'boolean' : undefined;
};

/**
 * A primitive, a literal of it, or either carrying a non-GraphQL brand
 * (`string & { __brand: 'UserId' }`) is that primitive: `'only'` is a String, not a one-value
 * enum. A union is a primitive only as `boolean`, which TypeScript writes as `true | false`.
 */
export const primitiveName = (type: Type, reader: ModelTypeReader): PrimitiveName | undefined => {
  if (type.flags & reader.ts.TypeFlags.Boolean) return 'boolean';
  if (type.isUnion()) return undefined;
  const members = type.isIntersection() ? type.types : [type];
  return members.map((member) => primitiveOf(member, reader)).find(Boolean);
};

// `boolean & Brand` and `('a' | 'b') & Brand` distribute into a union of branded literals.
const literalOf = (type: Type, reader: ModelTypeReader): Type | undefined => {
  const members = type.isIntersection() ? type.types : [type];
  return members.find((member) => member.flags & reader.ts.TypeFlags.Literal);
};

export const readOutput = (
  site: Site,
  reader: ModelTypeReader,
  cache: OutputCache,
): Result<GraphqlOutput> => {
  const state: OutputReader = { ...reader, cache, pending: [] };
  const result = readType(site, state);
  if (result.kind === 'rejected') return result;
  const filled = fillPendingObjects(state);
  return filled.kind === 'rejected' ? filled : result;
};

export type { Site };
export { propertySite };
export const declarationSource = (site: Site, reader: ModelTypeReader): object =>
  inspectSite(site, site.type, reader).definition.source;
export { resultSite };

const readType = (
  site: Site,
  reader: OutputReader,
  path: ReadonlySet<object> = new Set(),
): Result<GraphqlOutput> => {
  const { type } = site;
  if (isPromiseLike(type, reader))
    return rejected('Promise is only allowed as the outer resolver return type');
  const split = withoutNullish(type, reader);
  if (split.type.flags & reader.ts.TypeFlags.Never)
    return rejected(`${typeName(type, reader)} has no non-null GraphQL type`);
  const accepts = nullishAccepts(split.nullable, split.undefinable);
  const base = readBase(inspectSite(site, split.type, reader), reader, path);
  return accepts ? map(base, (value) => acceptNullish(value, accepts)) : base;
};

const readBase = (
  site: BaseSite,
  reader: OutputReader,
  path: ReadonlySet<object>,
): Result<GraphqlBaseOutput> => {
  const { type, cacheKey: key } = site;
  const variants = reader.cache.types.get(type) ?? new Map<object, GraphqlBaseOutput>();
  const cached = variants.get(key);
  if (cached) return ok(cached);
  const recursionKey = site.definition.source;
  if (path.has(recursionKey)) return rejected(`recursive output type ${typeName(type, reader)}`);
  const result = classify(site, reader, new Set([...path, recursionKey]));
  if (result.kind === 'ok') {
    variants.set(key, result.value);
    reader.cache.types.set(type, variants);
  }
  return result;
};

const toScalar = (brand: ScalarBrand): GraphqlBaseOutput => ({
  kind: 'graphqlScalar',
  name: brand.kind === 'id' ? 'ID' : brand.name,
});

/** A `ModelRef` or scalar brand decides the type before its structure does. */
const readBranded = (
  type: Type,
  reader: ModelTypeReader,
): Result<GraphqlBaseOutput> | undefined => {
  const reference = readReferenceTarget(type, reader);
  if (reference.kind !== 'absent')
    return reference.kind === 'ok' ? rejected(MISPLACED_MODEL_REF) : reference;
  const brand = readScalarBrand(type, reader);
  return brand.kind === 'absent' ? undefined : map(brand, toScalar);
};

const classify = (
  site: BaseSite,
  reader: OutputReader,
  path: ReadonlySet<object>,
): Result<GraphqlBaseOutput> => {
  const { type, definition } = site;
  const branded = readBranded(type, reader);
  if (branded) return branded;
  if (definition.name && type.isStringLiteral())
    return ok({ kind: 'enum', ...definition, values: [type.value] });
  const primitive = primitiveName(type, reader);
  if (primitive) return ok({ kind: 'scalar', name: primitive });
  if (type.isUnion() || site.alternatives.length > 1) return readUnion(site, reader, path);
  return readContainer(site, reader, path);
};

const readContainer = (
  site: BaseSite,
  reader: OutputReader,
  path: ReadonlySet<object>,
): Result<GraphqlBaseOutput> => {
  const { type } = site;
  if (reader.checker.isTupleType(type))
    return rejected(`tuple ${typeName(type, reader)} is not supported; use an array or an object`);
  const element = arrayElement(type, reader);
  if (!element) return readObject(site, reader);
  const item = elementSite(site, element, reader);
  return map(readType(item, reader, path), (items) => ({ kind: 'list', items }));
};

const resolvedMembers = (type: Type): Site[] =>
  type.isUnion() ? type.types.map((member) => ({ type: member, node: undefined })) : [];
const unionCandidates = (type: Type, alternatives: readonly Site[]) =>
  alternatives.length > 1 ? alternatives : resolvedMembers(type);
const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

// Members are sorted by name: the checker orders union members by internal type id, which is
// not stable across programs.
const readUnion = (
  { type, definition, alternatives }: BaseSite,
  reader: OutputReader,
  path: ReadonlySet<object>,
): Result<GraphqlBaseOutput> => {
  const candidates = unionCandidates(type, alternatives);
  const literals = resolvedMembers(type).map((member) => literalOf(member.type, reader));
  if (
    literals.length &&
    literals.every((literal) =>
      Boolean(literal && literal.flags & reader.ts.TypeFlags.BooleanLiteral),
    )
  )
    return ok({ kind: 'scalar', name: 'boolean' });
  const values = literals.map((literal) =>
    literal?.isStringLiteral() ? literal.value : undefined,
  );
  if (values.length && values.every((value) => value !== undefined))
    return ok({ kind: 'enum', ...definition, values });
  return objectUnion(type, definition, candidates, reader, path);
};

const objectUnion = (
  type: Type,
  definition: BaseSite['definition'],
  candidates: readonly Site[],
  reader: OutputReader,
  path: ReadonlySet<object>,
): Result<GraphqlBaseOutput> => {
  const members: GraphqlUnionMember[] = [];
  for (const member of candidates) {
    const result = readType(member, reader, path);
    if (result.kind === 'rejected') return result;
    if (result.value.kind === 'union') {
      members.push(...result.value.members);
      continue;
    }
    if (result.value.kind !== 'object')
      return rejected(
        `unsupported union ${typeName(type, reader)}: a union must be string literals or object types`,
      );
    const { name } = result.value;
    // A member's name must be one its `__typename` or `@IsTypeOf` can refer to.
    if (!name)
      return rejected(
        `union member ${typeName(member.type, reader)} must be a named object type; declare an alias`,
      );
    members.push({ ...result.value, name });
  }
  return ok({
    kind: 'union',
    ...definition,
    members: [...new Map(members.map((m) => [m.source, m])).values()].sort(byName),
  });
};

const isObjectLike = (type: Type, reader: ModelTypeReader): boolean => {
  if (type.isIntersection()) return type.types.every((member) => isObjectLike(member, reader));
  return Boolean(type.flags & reader.ts.TypeFlags.Object);
};

const readTypename = (
  symbol: Symbol | undefined,
  reader: ModelTypeReader,
): GraphqlTypenameTag | undefined => {
  if (!symbol) return undefined;
  const type = reader.checker.getTypeOfSymbol(symbol);
  return {
    literal: type.isStringLiteral() ? type.value : undefined,
    optional: Boolean(symbol.flags & reader.ts.SymbolFlags.Optional),
  };
};

// Fields are read after the object is cached, so recursive and shared references resolve to it.
const readObject = (site: BaseSite, reader: OutputReader): Result<GraphqlBaseOutput> => {
  const { type, definition } = site;
  // `Date`, `Map` and other lib types have members, but their data is not in those members.
  const builtIn = builtInName(type);
  if (builtIn) return rejected(`${builtIn} is a built-in type; expose it through a scalar brand`);
  const members = isObjectLike(type, reader)
    ? reader.checker.getPropertiesOfType(type).filter((symbol) => isOutputMember(symbol, reader))
    : [];
  const symbols = members.filter((symbol) => symbol.name !== '__typename');
  if (members.length === 0) return rejected(`unsupported output type ${typeName(type, reader)}`);
  if (reader.cache.objectCount >= MAX_OBJECT_TYPES)
    return rejected(
      `${typeName(type, reader)}: output exceeds ${MAX_OBJECT_TYPES} distinct object types`,
    );
  reader.cache.objectCount++;
  const fields: GraphqlField[] = [];
  const object: GraphqlObjectOutput = {
    kind: 'object',
    ...definition,
    fields,
    typename: readTypename(
      members.find((symbol) => symbol.name === '__typename'),
      reader,
    ),
  };
  reader.pending.push({ owner: site, label: typeName(type, reader), symbols, fields });
  return ok(object);
};

const fillPendingObjects = (reader: OutputReader): Result<void> => {
  for (const next of reader.pending) {
    for (const symbol of next.symbols) {
      const value = readType(propertySite(symbol, reader, next.owner), reader);
      if (value.kind === 'rejected')
        return rejected(`${next.label}.${symbol.name}: ${value.reason}`);
      const optional = Boolean(symbol.flags & reader.ts.SymbolFlags.Optional);
      next.fields.push({
        name: symbol.name,
        type: optional ? acceptNullish(value.value, 'undefined') : value.value,
      });
    }
  }
  return ok(undefined);
};
