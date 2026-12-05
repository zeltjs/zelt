import type { TypedPropertyInfo, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { AnyGqlScalar } from './gql-scalar.lib';
import type {
  GraphqlUnionMemberShape,
  GraphqlUnionResolution,
} from './graphql-union-resolution.lib';
import { decideGraphqlUnionResolution } from './graphql-union-resolution.lib';

type GraphqlTypeRef = {
  readonly type: string;
  readonly nullable: boolean;
};

type GraphqlObjectDefinition = {
  readonly name: string;
  readonly fields: Map<string, string>;
};

type GraphqlEnumDefinition = {
  readonly name: string;
  readonly values: readonly string[];
};

export type GraphqlScalarRef = {
  readonly modulePath: string;
  readonly exportName: string;
};

type GraphqlScalarDefinition = {
  readonly name: string;
  readonly ref: GraphqlScalarRef;
  readonly scalar: AnyGqlScalar;
};

export type GraphqlScalarTypeInfo = {
  kind: 'graphqlScalar';
  readonly name: string;
  readonly ref: GraphqlScalarRef;
  readonly scalar: AnyGqlScalar;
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
  kind: 'union';
  readonly types: readonly GraphqlOutputTypeInfo[];
};

type GraphqlTypedPropertyInfo = Omit<TypedPropertyInfo, 'type'> & {
  readonly type: GraphqlOutputTypeInfo;
};

type GraphqlObjectTypeInfo = {
  kind: 'object';
  readonly properties: readonly GraphqlTypedPropertyInfo[];
};

export type GraphqlNamedUnionMember = {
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
  readonly resolution: GraphqlUnionResolution;
};

type GraphqlTypeNameOwner = 'builtin' | 'model' | 'object' | 'enum' | 'scalar' | 'union';

export type GraphqlTypeContext = {
  /** Every GraphQL type kind shares one namespace, so names are tracked across kinds. */
  readonly typeNames: Map<string, GraphqlTypeNameOwner>;
  readonly objects: Map<string, GraphqlObjectDefinition>;
  readonly enums: Map<string, GraphqlEnumDefinition>;
  readonly scalars: Map<string, GraphqlScalarDefinition>;
  readonly unions: Map<string, GraphqlUnionDefinition>;
  /** Fields declared by the TS type an object came from; resolver fields are added on top. */
  readonly objectShapes: Map<string, GraphqlUnionMemberShape>;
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
): GraphqlTypeContext => ({
  typeNames: new Map<string, GraphqlTypeNameOwner>([
    ...BUILT_IN_TYPE_NAMES.map((name): [string, GraphqlTypeNameOwner] => [name, 'builtin']),
    ...[...modelNames].map((name): [string, GraphqlTypeNameOwner] => [name, 'model']),
  ]),
  objects: new Map(),
  enums: new Map(),
  scalars: new Map(),
  unions: new Map(),
  objectShapes: new Map(),
  enumFields: new Map(),
  referencedTypes: new Set(),
});

const primitiveMap: Record<string, string | undefined> = {
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
};

const isInternalBrandProperty = (name: string): boolean => name.startsWith('__@');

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

const renderType = (ref: GraphqlTypeRef): string => (ref.nullable ? ref.type : `${ref.type}!`);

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

const getStringLiteralUnionValues = (
  type: GraphqlOutputTypeInfo,
): readonly string[] | undefined => {
  if (type.kind !== 'union') return undefined;
  return getStringLiteralValues(type.types.filter((t) => !isNullishType(t)));
};

/** @throws {Error} */
const ensureEnum = (
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
  values: readonly string[],
): GraphqlTypeRef => {
  const enumName = claimTypeName(ctx, 'enum', nameHint ?? 'GraphqlEnum');
  const enumValues = values.map(toEnumValue);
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
  return { type: enumName, nullable: false };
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

/** @throws {Error} */
const ensureScalar = (ctx: GraphqlTypeContext, type: GraphqlScalarTypeInfo): GraphqlTypeRef => {
  const scalarName = claimTypeName(ctx, 'scalar', type.name);
  const existing = ctx.scalars.get(scalarName);
  if (
    existing &&
    (existing.ref.modulePath !== type.ref.modulePath ||
      existing.ref.exportName !== type.ref.exportName)
  ) {
    throw new Error(`Duplicate GraphQL scalar with incompatible refs: ${scalarName}`);
  }
  ctx.scalars.set(scalarName, {
    name: scalarName,
    ref: type.ref,
    scalar: type.scalar,
  });
  return { type: scalarName, nullable: false };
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
export const addEnumFieldMappingForType = (
  ctx: GraphqlTypeContext,
  objectName: string,
  fieldName: string,
  type: GraphqlOutputTypeInfo,
): void => {
  if (type.kind === 'graphqlScalar' || type.kind === 'graphqlNamedUnion') return;
  const awaited = type.kind === 'promise' ? type.inner : type;
  const unwrapped = awaited.kind === 'array' ? awaited.items : awaited;
  const values = getStringLiteralUnionValues(unwrapped);
  if (values) {
    addEnumFieldMapping(ctx, objectName, fieldName, values);
  }
};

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

const toObjectShape = (name: string, type: GraphqlObjectTypeInfo): GraphqlUnionMemberShape => ({
  name,
  fields: type.properties
    .filter((prop) => !isInternalBrandProperty(prop.name))
    .map((prop) => ({
      name: prop.name,
      optional: prop.optional,
      stringLiteral:
        prop.type.kind === 'literal' && typeof prop.type.value === 'string'
          ? prop.type.value
          : undefined,
    })),
});

const describeField = (field: GraphqlUnionMemberShape['fields'][number]): string =>
  `${field.name}${field.optional ? '?' : ''}=${field.stringLiteral ?? ''}`;

const haveSameShape = (left: GraphqlUnionMemberShape, right: GraphqlUnionMemberShape): boolean => {
  const leftFields = new Set(left.fields.map(describeField));
  return (
    leftFields.size === right.fields.length &&
    right.fields.every((field) => leftFields.has(describeField(field)))
  );
};

/** @throws {Error} */
const convertObject = (
  type: GraphqlObjectTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  if (!nameHint) {
    throw new Error('Anonymous object GraphQL output requires a name hint');
  }

  const object = ensureObject(ctx, nameHint);
  const shape = toObjectShape(object.name, type);
  const previous = ctx.objectShapes.get(object.name);
  // Merging would publish a type whose fields come from two different shapes,
  // e.g. Success<User> and Success<Post> both named by a colliding hint.
  if (previous && !haveSameShape(previous, shape)) {
    throw new Error(`Duplicate GraphQL object type with different fields: ${object.name}`);
  }
  ctx.objectShapes.set(object.name, shape);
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

  return { type: object.name, nullable: false };
};

/** @throws {Error} */
const convertUnion = (
  type: GraphqlUnionTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const nonNullishTypes = type.types.filter((t) => !isNullishType(t));
  const nullable = nonNullishTypes.length !== type.types.length;
  const stringLiteralValues = getStringLiteralValues(nonNullishTypes);
  if (stringLiteralValues) {
    const enumRef = ensureEnum(ctx, nameHint, stringLiteralValues);
    return { ...enumRef, nullable };
  }

  if (nonNullishTypes.length === 1) {
    const inner = convertTypeInfoToGraphqlRef(
      nonNullishTypes[0] ?? { kind: 'unknown' },
      ctx,
      nameHint,
    );
    return { ...inner, nullable: inner.nullable || nullable };
  }

  throw new Error('GraphQL output union support is limited to nullable values and string enums');
};

/** @throws {Error} */
const ensureNamedUnion = (
  type: GraphqlNamedUnionTypeInfo,
  ctx: GraphqlTypeContext,
): GraphqlTypeRef => {
  const unionName = claimTypeName(ctx, 'union', type.name);
  const members = type.members.map((member) => {
    const objectName = toGraphqlTypeName(member.name);
    const ref = convertTypeInfoToGraphqlRef(member.type, ctx, objectName);
    if (ref.type !== objectName || ref.nullable) {
      throw new Error(
        `GraphQL union member must be a named object type: ${unionName}.${objectName}`,
      );
    }
    const shape = ctx.objectShapes.get(objectName);
    if (!shape) {
      throw new Error(`GraphQL union member must be an object type: ${unionName}.${objectName}`);
    }
    return shape;
  });

  const memberNames = members.map((member) => member.name);
  const existing = ctx.unions.get(unionName);
  if (existing) {
    const existingSet = new Set(existing.members);
    const sameSet =
      existingSet.size === memberNames.length && memberNames.every((name) => existingSet.has(name));
    if (!sameSet) {
      throw new Error(`Duplicate GraphQL union with incompatible members: ${unionName}`);
    }
  }
  ctx.unions.set(unionName, {
    name: unionName,
    members: memberNames,
    resolution: decideGraphqlUnionResolution(unionName, members),
  });
  return { type: unionName, nullable: type.nullable };
};

/** @throws {Error} */
const convertPrimitive = (type: TypeInfo & { kind: 'primitive' }): GraphqlTypeRef => {
  if (type.type === 'null' || type.type === 'undefined') {
    throw new Error(`Bare ${type.type} GraphQL output type is not supported`);
  }
  const mapped = primitiveMap[type.type];
  if (!mapped) throw new Error(`Unsupported GraphQL primitive output type: ${type.type}`);
  return { type: mapped, nullable: false };
};

const convertLiteral = (type: TypeInfo & { kind: 'literal' }): GraphqlTypeRef => {
  if (typeof type.value === 'string') return { type: 'String', nullable: false };
  if (typeof type.value === 'number') return { type: 'Float', nullable: false };
  return { type: 'Boolean', nullable: false };
};

/** @throws {Error} */
export const convertTypeInfoToGraphqlRef = (
  type: GraphqlOutputTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint?: string,
): GraphqlTypeRef => {
  if (type.kind === 'graphqlScalar') return ensureScalar(ctx, type);
  if (type.kind === 'graphqlNamedUnion') return ensureNamedUnion(type, ctx);

  return match(type)
    .with({ kind: 'primitive' }, convertPrimitive)
    .with({ kind: 'literal' }, convertLiteral)
    .with({ kind: 'array' }, (t) => {
      const inner = convertTypeInfoToGraphqlRef(t.items, ctx, nameHint);
      return { type: `[${renderType(inner)}]`, nullable: false };
    })
    .with({ kind: 'object' }, (t) => convertObject(t, ctx, nameHint))
    .with({ kind: 'union' }, (t) => convertUnion(t, ctx, nameHint))
    .with({ kind: 'promise' }, (t) => convertTypeInfoToGraphqlRef(t.inner, ctx, nameHint))
    .with({ kind: 'named' }, (t) => {
      const name = toGraphqlTypeName(t.name);
      ctx.referencedTypes.add(name);
      return { type: name, nullable: false };
    })
    .with({ kind: 'ref' }, (t) => {
      const name = toGraphqlTypeName(t.name);
      ctx.referencedTypes.add(name);
      return { type: name, nullable: false };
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
): void => {
  if (isInternalBrandProperty(fieldName)) return;
  if (!GRAPHQL_NAME_PATTERN.test(fieldName)) {
    throw new Error(`Invalid GraphQL field name: ${objectName}.${fieldName}`);
  }
  const object = ensureObject(ctx, objectName);
  const ref = convertTypeInfoToGraphqlRef(type, ctx, typeNameHint);
  const fieldRef = { ...ref, nullable: ref.nullable || options.nullable === true };
  addFieldDefinition(object, fieldName, renderType(fieldRef));

  const enumValues = getStringLiteralUnionValues(type);
  if (enumValues) {
    addEnumFieldMapping(ctx, object.name, fieldName, enumValues);
  }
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
    type: renderType(ref),
    nullable: ref.nullable,
    definitions: renderGraphqlDefinitions(ctx),
  };
};
