import { MAX_LIST_DEPTH } from '../../../runtime/model.types';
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
  GraphqlUnionOutput,
} from './output.types';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;

// Generics can produce a new object type at every level (`Grow<T> = { next: Grow<T[]> }`), so
// reuse alone does not terminate. Real schemas define far fewer distinct objects than this.
export const MAX_OBJECT_TYPES = 10_000;

export type OutputGraph = {
  objectCount: number;
  readonly objects: Map<Type, GraphqlObjectOutput>;
  readonly unions: Map<Type, GraphqlUnionOutput>;
};

export const createOutputGraph = (): OutputGraph => ({
  objectCount: 0,
  objects: new Map(),
  unions: new Map(),
});

type Enclosing = { readonly object: GraphqlObjectOutput; readonly outer: Enclosing | undefined };
type PendingObject = {
  readonly enclosing: Enclosing | undefined;
  readonly label: string;
  readonly symbols: readonly Symbol[];
  readonly fields: GraphqlField[];
};

type OutputReader = ModelTypeReader & {
  readonly graph: OutputGraph;
  readonly enclosing?: Enclosing | undefined;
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
  type: Type,
  reader: ModelTypeReader,
  graph: OutputGraph,
): Result<GraphqlOutput> => {
  const state: OutputReader = { ...reader, graph, pending: [] };
  const result = readType(type, state);
  if (result.kind === 'rejected') return result;
  const filled = fillPendingObjects(state);
  return filled.kind === 'rejected' ? filled : result;
};

const readType = (
  type: Type,
  reader: OutputReader,
  path: ReadonlySet<Type> = new Set(),
): Result<GraphqlOutput> => {
  if (isPromiseLike(type, reader))
    return rejected('Promise is only allowed as the outer resolver return type');
  const split = withoutNullish(type, reader);
  if (split.type.flags & reader.ts.TypeFlags.Never)
    return rejected(`${typeName(type, reader)} has no non-null GraphQL type`);
  const accepts = nullishAccepts(split.nullable, split.undefinable);
  const base = classify(split.type, type, reader, path);
  return accepts ? map(base, (value) => acceptNullish(value, accepts)) : base;
};

// A nullable union may carry the only name the checker retained. A named
// non-null type always owns its definition, even when a wrapper has a name.
const definitionOf = (type: Type, original: Type) => {
  const name = declaredName(type);
  if (name) return { name, source: type };
  const outer = declaredName(original);
  return { name: outer, source: outer ? original : type };
};
type Definition = ReturnType<typeof definitionOf>;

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
  type: Type,
  original: Type,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlBaseOutput> => {
  const branded = readBranded(type, reader);
  if (branded) return branded;
  const primitive = primitiveName(type, reader);
  if (primitive) return ok({ kind: 'scalar', name: primitive });
  if (type.isUnion()) return readUnion(type, definitionOf(type, original), reader, path);
  if (reader.checker.isTupleType(type))
    return rejected(`tuple ${typeName(type, reader)} is not supported; use an array or an object`);
  const element = arrayElement(type, reader);
  if (!element) return readObject(type, definitionOf(type, original), reader);
  return readList(type, element, reader, path);
};

const readList = (
  type: Type,
  element: Type,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlBaseOutput> => {
  if (path.has(type)) return rejected(`recursive output type ${typeName(type, reader)}`);
  if (path.size >= MAX_LIST_DEPTH) return rejected(`output exceeds ${MAX_LIST_DEPTH} nested lists`);
  return map(readType(element, reader, new Set([...path, type])), (items) => ({
    kind: 'list',
    items,
  }));
};

const byName = (left: { readonly name: string }, right: { readonly name: string }): number =>
  left.name < right.name ? -1 : Number(left.name > right.name);

// Members are sorted by name: the checker orders union members by internal type id, which is
// not stable across programs.
const readUnion = (
  type: import('typescript').UnionType,
  definition: Definition,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlBaseOutput> => {
  const literals = type.types.map((member) => literalOf(member, reader));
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
  return objectUnion(type, definition, reader, path);
};

const objectUnion = (
  type: import('typescript').UnionType,
  definition: Definition,
  reader: OutputReader,
  path: ReadonlySet<Type>,
): Result<GraphqlBaseOutput> => {
  const known = reader.graph.unions.get(definition.source);
  if (known) return ok(known);
  const members: GraphqlUnionMember[] = [];
  for (const member of type.types) {
    const result = readType(member, reader, path);
    if (result.kind === 'rejected') return result;
    const value = result.value;
    if (value.kind !== 'object')
      return rejected(
        `unsupported union ${typeName(type, reader)}: a union must be string literals or object types`,
      );
    if (!value.name)
      return rejected(
        `union member ${typeName(member, reader)} must be a named object type; declare an alias`,
      );
    members.push({ ...value, name: value.name });
  }
  const union: GraphqlUnionOutput = { kind: 'union', ...definition, members: members.sort(byName) };
  if (definition.name) reader.graph.unions.set(definition.source, union);
  return ok(union);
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

const objectAt = (reader: OutputReader, definition: Definition) => {
  if (definition.name) return reader.graph.objects.get(definition.source);
  for (let parent = reader.enclosing; parent; parent = parent.outer) {
    if (parent.object.source === definition.source) return parent.object;
  }
  return undefined;
};

const outputMembers = (type: Type, reader: ModelTypeReader) =>
  isObjectLike(type, reader)
    ? reader.checker.getPropertiesOfType(type).filter((symbol) => isOutputMember(symbol, reader))
    : [];

// Register the definition before reading its fields so a back edge can refer to it.
const readObject = (
  type: Type,
  definition: Definition,
  reader: OutputReader,
): Result<GraphqlBaseOutput> => {
  const existing = objectAt(reader, definition);
  if (existing) return ok(existing);
  // `Date`, `Map` and other lib types have members, but their data is not in those members.
  const builtIn = builtInName(type);
  if (builtIn) return rejected(`${builtIn} is a built-in type; expose it through a scalar brand`);
  const members = outputMembers(type, reader);
  const symbols = members.filter((symbol) => symbol.name !== '__typename');
  if (members.length === 0) return rejected(`unsupported output type ${typeName(type, reader)}`);
  if (reader.graph.objectCount >= MAX_OBJECT_TYPES)
    return rejected(
      `${typeName(type, reader)}: output exceeds ${MAX_OBJECT_TYPES} distinct object types`,
    );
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
  reader.graph.objectCount++;
  if (definition.name) reader.graph.objects.set(definition.source, object);
  const enclosing = definition.name ? undefined : { object, outer: reader.enclosing };
  reader.pending.push({ label: typeName(type, reader), symbols, fields, enclosing });
  return ok(object);
};

const fillPendingObjects = (reader: OutputReader): Result<void> => {
  for (const next of reader.pending) {
    for (const symbol of next.symbols) {
      const value = readType(reader.checker.getTypeOfSymbol(symbol), {
        ...reader,
        enclosing: next.enclosing,
      });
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
