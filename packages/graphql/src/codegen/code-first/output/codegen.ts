import type { TypedPropertyInfo, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { GraphqlModelScalar, GraphqlModelValue } from '../../../runtime/model.types';
import { renderOutputValue } from '../../../runtime/model.types';

type GraphqlTypeRef = {
  readonly value: GraphqlModelValue;
  readonly enumValues?: readonly string[];
};

type GraphqlObjectDefinition = {
  readonly name: string;
  readonly fields: Map<string, string>;
};

type GraphqlEnumDefinition = {
  readonly name: string;
  readonly values: readonly string[];
};

type GraphqlScalarDefinition = {
  readonly name: string;
};

/** A GraphQL scalar read from a type's scalar brand. `ID` is the built-in scalar. */
export type GraphqlScalarTypeInfo = {
  kind: 'graphqlScalar';
  readonly name: string;
};

type GraphqlArrayTypeInfo = {
  kind: 'array';
  readonly items: GraphqlOutputTypeInfo;
};

type GraphqlPromiseTypeInfo = {
  kind: 'promise';
  readonly inner: GraphqlOutputTypeInfo;
};

type GraphqlUnionTypeInfo = {
  readonly name?: string;
  kind: 'union';
  readonly types: readonly GraphqlOutputTypeInfo[];
};

type GraphqlTypedPropertyInfo = Omit<TypedPropertyInfo, 'type'> & {
  readonly type: GraphqlOutputTypeInfo;
};

type GraphqlObjectTypeInfo = {
  readonly name?: string;
  readonly source?: object;
  kind: 'object';
  readonly properties: readonly GraphqlTypedPropertyInfo[];
};

export type GraphqlNamedUnionMember = {
  readonly source: object;
  readonly name: string;
  readonly type: GraphqlOutputTypeInfo;
};

export type GraphqlNamedUnionTypeInfo = {
  kind: 'graphqlNamedUnion';
  readonly name: string;
  readonly nullable: boolean;
  readonly members: readonly GraphqlNamedUnionMember[];
};

type GraphqlPrimitiveTypeInfo = Exclude<
  TypeInfo,
  { kind: 'array' } | { kind: 'promise' } | { kind: 'union' } | { kind: 'object' }
>;

export type GraphqlOutputTypeInfo =
  | GraphqlPrimitiveTypeInfo
  | GraphqlArrayTypeInfo
  | GraphqlPromiseTypeInfo
  | GraphqlUnionTypeInfo
  | GraphqlObjectTypeInfo
  | GraphqlScalarTypeInfo
  | GraphqlNamedUnionTypeInfo;

type GraphqlUnionDefinition = {
  readonly name: string;
  readonly members: readonly string[];
};

type GraphqlTypeNameOwner = 'builtin' | 'model' | 'object' | 'enum' | 'scalar' | 'union';

export type GraphqlTypeContext = {
  /** Every GraphQL type kind shares one namespace, so names are tracked across kinds. */
  readonly typeNames: Map<string, GraphqlTypeNameOwner>;
  readonly objects: Map<string, GraphqlObjectDefinition>;
  readonly enums: Map<string, GraphqlEnumDefinition>;
  readonly scalars: Map<string, GraphqlScalarDefinition>;
  /** Scalar names registered with `graphql({ scalars })`; a branded type must use one of them. */
  readonly registeredScalars: ReadonlySet<string>;
  readonly unions: Map<string, GraphqlUnionDefinition>;
  readonly outputTypes: Map<object, GraphqlOutputTypeInfo>;
  readonly objectNames: Map<object, string>;
  readonly objectSources: Map<string, object>;
  readonly unionMembers: Map<string, GraphqlNamedUnionMember>;
  readonly enumFields: Map<string, Map<string, Readonly<Record<string, string>>>>;
  readonly referencedTypes: Set<string>;
};

export type GraphqlTypeResult = {
  readonly type: string;
  readonly nullable: boolean;
  readonly definitions: readonly string[];
};

const BUILT_IN_TYPE_NAMES = [
  'String',
  'Float',
  'Int',
  'Boolean',
  'ID',
  'Query',
  'Mutation',
  'Subscription',
];

export const createGraphqlTypeContext = (
  modelNames: ReadonlySet<string> = new Set(),
  registeredScalars: ReadonlySet<string> = new Set(),
): GraphqlTypeContext => ({
  typeNames: new Map<string, GraphqlTypeNameOwner>([
    ...BUILT_IN_TYPE_NAMES.map((name): [string, GraphqlTypeNameOwner] => [name, 'builtin']),
    ...[...modelNames].map((name): [string, GraphqlTypeNameOwner] => [name, 'model']),
  ]),
  objects: new Map(),
  enums: new Map(),
  scalars: new Map(),
  registeredScalars,
  unions: new Map(),
  outputTypes: new Map(),
  objectNames: new Map(),
  objectSources: new Map(),
  unionMembers: new Map(),
  enumFields: new Map(),
  referencedTypes: new Set(),
});

const scalarRef = (name: GraphqlModelScalar): GraphqlTypeRef => ({
  value: { kind: 'scalar', name },
});

const isInternalProperty = (name: string): boolean =>
  name.startsWith('__@') || name === '__typename';

const toPascalCase = (value: string): string => {
  const parts = value.match(/[A-Za-z0-9]+/g) ?? [];
  const joined = parts.map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`).join('');
  return joined.length > 0 ? joined : 'Value';
};

const toGraphqlTypeName = (value: string): string => {
  const name = toPascalCase(value);
  return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
};

const toEnumValue = (value: string): string => {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const name = normalized.length > 0 ? normalized : 'VALUE';
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
};

// Names are never rewritten on conflict: a silently renamed type would break existing clients.
/** @throws {Error} */
const claimTypeName = (
  ctx: GraphqlTypeContext,
  owner: GraphqlTypeNameOwner,
  declared: string,
): string => {
  const name = toGraphqlTypeName(declared);
  const holder = ctx.typeNames.get(name);
  if (holder !== undefined && holder !== owner) {
    throw new Error(`GraphQL type name conflict: ${name} is used as both ${holder} and ${owner}`);
  }
  ctx.typeNames.set(name, owner);
  return name;
};

const isNullishType = (type: GraphqlOutputTypeInfo): boolean =>
  type.kind === 'primitive' && (type.type === 'null' || type.type === 'undefined');

const getStringLiteralValues = (
  types: readonly GraphqlOutputTypeInfo[],
): readonly string[] | undefined => {
  const values: string[] = [];
  for (const type of types) {
    if (type.kind !== 'literal' || typeof type.value !== 'string') return undefined;
    values.push(type.value);
  }
  return values;
};

/** @throws {Error} */
const ensureEnum = (
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
  values: readonly string[],
): GraphqlTypeRef => {
  const enumName = claimTypeName(ctx, 'enum', nameHint ?? 'GraphqlEnum');
  const enumValues = values.map(toEnumValue);
  if (new Set(enumValues).size !== enumValues.length)
    throw new Error(
      `Duplicate GraphQL enum value in ${enumName} after normalization: ${enumValues.join(', ')}`,
    );
  const existing = ctx.enums.get(enumName);
  if (existing) {
    const existingSet = new Set(existing.values);
    const sameSet =
      existingSet.size === enumValues.length && enumValues.every((v) => existingSet.has(v));
    if (!sameSet) {
      throw new Error(`Duplicate GraphQL enum with incompatible values: ${enumName}`);
    }
  }
  ctx.enums.set(enumName, { name: enumName, values: enumValues });
  return {
    value: { kind: 'enum', name: enumName },
    enumValues: values,
  };
};

/** @throws {Error} */
const ensureObject = (ctx: GraphqlTypeContext, name: string): GraphqlObjectDefinition => {
  const objectName = claimTypeName(ctx, 'object', name);
  const existing = ctx.objects.get(objectName);
  if (existing) return existing;
  const created = { name: objectName, fields: new Map<string, string>() };
  ctx.objects.set(objectName, created);
  return created;
};

/**
 * Scalar names are used as written: renaming would split the name between the type, the schema
 * and the registration.
 * @throws {Error}
 */
const ensureScalar = (ctx: GraphqlTypeContext, name: string): GraphqlTypeRef => {
  if (name === 'ID') return scalarRef('ID');
  if (!ctx.registeredScalars.has(name)) {
    throw new Error(`GraphQL scalar ${name} is not registered; add it to graphql({ scalars })`);
  }
  const holder = ctx.typeNames.get(name);
  if (holder !== undefined && holder !== 'scalar') {
    throw new Error(`GraphQL type name conflict: ${name} is used as both ${holder} and scalar`);
  }
  ctx.typeNames.set(name, 'scalar');
  ctx.scalars.set(name, { name });
  return { value: { kind: 'customScalar', name } };
};

/** @throws {Error} */
const addFieldDefinition = (
  object: GraphqlObjectDefinition,
  fieldName: string,
  renderedType: string,
): void => {
  const existing = object.fields.get(fieldName);
  if (existing && existing !== renderedType) {
    throw new Error(`Duplicate GraphQL field with incompatible type: ${object.name}.${fieldName}`);
  }
  object.fields.set(fieldName, renderedType);
};

// Records the TS literal -> GraphQL enum value mapping so the generated
// runtime can convert resolver return values (e.g. 'low_stock' -> LOW_STOCK).
// Used for both object fields and Query/Mutation root fields.
const addEnumFieldMapping = (
  ctx: GraphqlTypeContext,
  objectName: string,
  fieldName: string,
  values: readonly string[],
): void => {
  const objectFields =
    ctx.enumFields.get(objectName) ?? new Map<string, Readonly<Record<string, string>>>();
  objectFields.set(
    fieldName,
    Object.fromEntries(values.map((value) => [value, toEnumValue(value)])),
  );
  ctx.enumFields.set(objectName, objectFields);
};

/** @throws {Error} */
const convertObject = (
  type: GraphqlObjectTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const registered = type.source && ctx.objectNames.get(type.source);
  if (registered) return { value: { kind: 'object', name: registered } };
  const declared = type.name ?? nameHint;
  if (!declared) {
    throw new Error('Anonymous object GraphQL output requires a name hint');
  }

  const object = ensureObject(ctx, declared);
  const ref: GraphqlTypeRef = { value: { kind: 'object', name: object.name } };
  if (type.source) registerObjectSource(ctx, object.name, type.source);
  for (const prop of type.properties) {
    addGraphqlField(
      ctx,
      object.name,
      prop.name,
      prop.type,
      `${object.name}${toPascalCase(prop.name)}`,
      {
        nullable: prop.optional,
      },
    );
  }

  return ref;
};

// GraphQL has one nullable marker, while provider validation distinguishes null from undefined.
const wrapNullish = (ref: GraphqlTypeRef, nullable: boolean, optional: boolean): GraphqlTypeRef => {
  const inner: GraphqlModelValue = nullable ? { kind: 'nullable', inner: ref.value } : ref.value;
  return {
    ...ref,
    value: optional ? { kind: 'optional', inner } : inner,
  };
};

/** @throws {Error} */
const convertUnion = (
  type: GraphqlUnionTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const nonNullishTypes = type.types.filter((t) => !isNullishType(t));
  const nullable = type.types.some((t) => t.kind === 'primitive' && t.type === 'null');
  const optional = type.types.some((t) => t.kind === 'primitive' && t.type === 'undefined');
  const stringLiteralValues = getStringLiteralValues(nonNullishTypes);
  if (stringLiteralValues) {
    const enumRef = ensureEnum(ctx, type.name ?? nameHint, stringLiteralValues);
    return wrapNullish(enumRef, nullable, optional);
  }

  if (nonNullishTypes.length === 1) {
    const inner = convertTypeInfoToGraphqlRef(
      nonNullishTypes[0] ?? { kind: 'unknown' },
      ctx,
      nameHint,
    );
    return wrapNullish(inner, nullable, optional);
  }

  throw new Error('GraphQL output union support is limited to nullable values and string enums');
};

/** @throws {Error} */
const registerObjectSource = (ctx: GraphqlTypeContext, name: string, source: object) => {
  const existing = ctx.objectSources.get(name);
  if (existing && existing !== source) throw new Error(`Duplicate GraphQL object type: ${name}`);
  ctx.objectSources.set(name, source);
  ctx.objectNames.set(source, name);
};

/** @throws {Error} */
const registerMembers = (
  ctx: GraphqlTypeContext,
  union: string,
  members: readonly GraphqlNamedUnionMember[],
): string[] => {
  const names = new Set<string>();
  for (const member of members) {
    const name = toGraphqlTypeName(member.name);
    if (names.has(name)) throw new Error(`union ${union} has two members named ${name}`);
    names.add(name);
  }
  for (const member of members) {
    const name = toGraphqlTypeName(member.name);
    ctx.unionMembers.set(name, member);
    const ref = convertTypeInfoToGraphqlRef(member.type, ctx, name);
    if (ref.value.kind !== 'object' || ref.value.name !== name)
      throw new Error(`GraphQL union member must be a named object type: ${union}.${name}`);
  }
  return [...names];
};

/** @throws {Error} */
const ensureNamedUnion = (
  type: GraphqlNamedUnionTypeInfo,
  ctx: GraphqlTypeContext,
): GraphqlTypeRef => {
  const unionName = claimTypeName(ctx, 'union', type.name);
  const memberNames = registerMembers(ctx, unionName, type.members);
  const existing = ctx.unions.get(unionName);
  if (existing) {
    const existingSet = new Set(existing.members);
    const sameSet =
      existingSet.size === memberNames.length && memberNames.every((name) => existingSet.has(name));
    if (!sameSet) {
      throw new Error(`Duplicate GraphQL union with incompatible members: ${unionName}`);
    }
  }
  ctx.unions.set(unionName, { name: unionName, members: memberNames });

  return wrapNullish({ value: { kind: 'object', name: unionName } }, type.nullable, false);
};

/** @throws {Error} */
const convertPrimitive = (type: TypeInfo & { kind: 'primitive' }): GraphqlTypeRef => {
  if (type.type === 'null' || type.type === 'undefined') {
    throw new Error(`Bare ${type.type} GraphQL output type is not supported`);
  }
  return scalarRef(type.type);
};

const convertLiteral = (type: TypeInfo & { kind: 'literal' }): GraphqlTypeRef => {
  if (typeof type.value === 'string') return scalarRef('string');
  if (typeof type.value === 'number') return scalarRef('number');
  return scalarRef('boolean');
};

/** @throws {Error} */
export const convertTypeInfoToGraphqlRef = (
  type: GraphqlOutputTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint?: string,
): GraphqlTypeRef => {
  if (type.kind === 'graphqlScalar') return ensureScalar(ctx, type.name);
  if (type.kind === 'graphqlNamedUnion') return ensureNamedUnion(type, ctx);

  return match(type)
    .returnType<GraphqlTypeRef>()
    .with({ kind: 'primitive' }, convertPrimitive)
    .with({ kind: 'literal' }, convertLiteral)
    .with({ kind: 'array' }, (t) => {
      const inner = convertTypeInfoToGraphqlRef(t.items, ctx, nameHint);
      return {
        value: { kind: 'array', item: inner.value },
        ...(inner.enumValues && { enumValues: inner.enumValues }),
      };
    })
    .with({ kind: 'object' }, (t) => convertObject(t, ctx, nameHint))
    .with({ kind: 'union' }, (t) => convertUnion(t, ctx, nameHint))
    .with({ kind: 'promise' }, (t) => convertTypeInfoToGraphqlRef(t.inner, ctx, nameHint))
    .with({ kind: 'named' }, { kind: 'ref' }, (t) => {
      const name = toGraphqlTypeName(t.name);
      ctx.referencedTypes.add(name);
      return { value: { kind: 'object', name } };
    })
    .with({ kind: 'unknown' }, () => {
      throw new Error('Unsupported GraphQL unknown output type');
    })
    .exhaustive();
};

const GRAPHQL_NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/;

/** @throws {Error} */
export const addGraphqlField = (
  ctx: GraphqlTypeContext,
  objectName: string,
  fieldName: string,
  type: GraphqlOutputTypeInfo,
  typeNameHint?: string,
  options: { readonly nullable?: boolean } = {},
): string | undefined => {
  if (isInternalProperty(fieldName)) return undefined;
  if (!GRAPHQL_NAME_PATTERN.test(fieldName)) {
    throw new Error(`Invalid GraphQL field name: ${objectName}.${fieldName}`);
  }
  const object = ensureObject(ctx, objectName);
  const ref = resolveOutputField(ctx, object.name, fieldName, type, typeNameHint);
  const value = options.nullable ? wrapNullish(ref, true, false).value : ref.value;
  addFieldDefinition(object, fieldName, renderOutputValue(value));
  return object.name;
};

/** @throws {Error} */
export const resolveOutputField = (
  ctx: GraphqlTypeContext,
  owner: string,
  field: string,
  type: GraphqlOutputTypeInfo,
  hint?: string,
): GraphqlTypeRef => {
  const ref = convertTypeInfoToGraphqlRef(type, ctx, hint ?? owner + toPascalCase(field));
  if (ref.enumValues) addEnumFieldMapping(ctx, owner, field, ref.enumValues);
  return ref;
};

const printObject = (object: GraphqlObjectDefinition): string => {
  const fields = [...object.fields.entries()].map(([name, type]) => `  ${name}: ${type}`);
  return `type ${object.name} {\n${fields.join('\n')}\n}`;
};

const printEnum = (definition: GraphqlEnumDefinition): string => {
  const values = definition.values.map((value) => `  ${value}`);
  return `enum ${definition.name} {\n${values.join('\n')}\n}`;
};

const printScalar = (definition: GraphqlScalarDefinition): string => `scalar ${definition.name}`;

const printUnion = (definition: GraphqlUnionDefinition): string =>
  `union ${definition.name} = ${definition.members.join(' | ')}`;

/** @throws {Error} */
export const renderGraphqlDefinitions = (ctx: GraphqlTypeContext): readonly string[] => {
  for (const object of ctx.objects.values()) {
    if (object.fields.size === 0)
      throw new Error(`GraphQL object ${object.name} requires at least one public field`);
  }
  for (const name of ctx.referencedTypes) {
    if (!ctx.objects.has(name) && !ctx.enums.has(name) && !ctx.scalars.has(name)) {
      throw new Error(`Unregistered GraphQL type referenced: ${name}`);
    }
  }
  return [
    ...[...ctx.scalars.values()].map(printScalar),
    ...[...ctx.objects.values()].map(printObject),
    ...[...ctx.enums.values()].map(printEnum),
    ...[...ctx.unions.values()].map(printUnion),
  ];
};

/** @throws {Error} */
export const typeInfoToGraphqlType = (
  type: GraphqlOutputTypeInfo,
  nameHint?: string,
): GraphqlTypeResult => {
  const ctx = createGraphqlTypeContext();
  const ref = convertTypeInfoToGraphqlRef(type, ctx, nameHint);
  return {
    type: renderOutputValue(ref.value),
    nullable: ref.value.kind === 'nullable' || ref.value.kind === 'optional',
    definitions: renderGraphqlDefinitions(ctx),
  };
};
