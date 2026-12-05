import type { TypeInfo, TypeName } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { AnyGqlScalar } from './gql-scalar.lib';
import {
  GRAPHQL_PRIMITIVE_NAMES,
  isBooleanLiterals,
  isNullish,
  nameGraphqlType,
  toGraphqlTypeName,
  toPascalCase,
} from './graphql-type-name.lib';
import type {
  DeclaredType,
  EnumOwner,
  GraphqlScalarRef,
  GraphqlTypeRegistry,
  ObjectOwner,
  UnionOwner,
} from './graphql-type-registry.lib';
import {
  claimGraphqlTypeName,
  createGraphqlTypeRegistry,
  describeShape,
  graphqlTypeOwners,
  isSameSet,
} from './graphql-type-registry.lib';

export type { GraphqlScalarRef } from './graphql-type-registry.lib';

export type GraphqlTypeRef = {
  readonly type: string;
  readonly nullable: boolean;
  /** The enum the type holds, directly or as the items of one list. */
  readonly enum?: { readonly name: string; readonly listed: boolean };
};

export type GraphqlScalarTypeInfo = {
  kind: 'graphqlScalar';
  readonly name: string;
  /** Where the runtime imports the scalar from, as written at the annotation site. */
  readonly ref: GraphqlScalarRef;
  readonly scalar: AnyGqlScalar;
  /**
   * The variable that declares the scalar, spelled with its location. The same scalar imported
   * directly and through a re-export has one declaration. Absent when the annotation does not
   * resolve to a variable.
   */
  readonly declaration?: string;
  /** The type the scalar stands for. A type declared inside it may be referenced elsewhere. */
  readonly replaces?: GraphqlOutputTypeInfo;
};

type GraphqlPropertyInfo = {
  readonly name: string;
  readonly type: GraphqlOutputTypeInfo;
  readonly optional: boolean;
  readonly accessor?: boolean;
};

type GraphqlObjectTypeInfo = {
  kind: 'object';
  readonly properties: readonly GraphqlPropertyInfo[];
  readonly name?: TypeName;
};

type GraphqlUnionTypeInfo = {
  kind: 'union';
  readonly types: readonly GraphqlOutputTypeInfo[];
  readonly name?: TypeName;
};

type GraphqlValueTypeInfo = Exclude<
  TypeInfo,
  { kind: 'array' } | { kind: 'promise' } | { kind: 'union' } | { kind: 'object' }
>;

export type GraphqlOutputTypeInfo =
  | GraphqlValueTypeInfo
  | { kind: 'array'; readonly items: GraphqlOutputTypeInfo }
  | { kind: 'promise'; readonly inner: GraphqlOutputTypeInfo }
  | GraphqlUnionTypeInfo
  | GraphqlObjectTypeInfo
  | { kind: 'reference'; readonly name: TypeName }
  | { kind: 'typeParameter'; readonly name: string }
  | { kind: 'unbounded'; readonly text: string }
  | GraphqlScalarTypeInfo;

type GraphqlDefinition = GraphqlObjectTypeInfo | GraphqlUnionTypeInfo;

export type GraphqlTypeContext = {
  readonly registry: GraphqlTypeRegistry;
  /** The definition of each declared TypeScript type, by identity. */
  readonly definitions: Map<string, GraphqlDefinition>;
  /** The enum each field holds, by object name and field name. */
  readonly enumFields: Map<string, Map<string, string>>;
  /** The GraphQL name each declared type is being defined under, by identity. */
  readonly open: Map<string, string>;
  readonly referencedTypes: Set<string>;
};

export type GraphqlTypeResult = {
  readonly type: string;
  readonly nullable: boolean;
  readonly definitions: readonly string[];
};

/** Where a type is being converted: what names an unnamed type there, and how to report it. */
type Site = {
  readonly nameHint: string | undefined;
  readonly path: string;
};

export const createGraphqlTypeContext = (
  modelNames: ReadonlySet<string> = new Set(),
): GraphqlTypeContext => ({
  registry: createGraphqlTypeRegistry(modelNames),
  definitions: new Map(),
  enumFields: new Map(),
  open: new Map(),
  referencedTypes: new Set(),
});

const isInternalBrandProperty = (name: string): boolean => name.startsWith('__@');

const toEnumValue = (value: string): string => {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const name = normalized.length > 0 ? normalized : 'VALUE';
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
};

const labelOf = (name: TypeName): string => `${name.text} (${name.declaration})`;

const declaredType = (name: TypeName): DeclaredType => ({
  identity: name.identity,
  label: labelOf(name),
});

const propertyNames = (definition: GraphqlDefinition): string[] =>
  definition.kind === 'object' ? definition.properties.map((prop) => prop.name) : [];

// One identity is one TypeScript type. Meeting it again with other properties means the two
// definitions were read from different sources of truth.
/** @throws {Error} */
const rememberDefinition = (
  ctx: GraphqlTypeContext,
  name: TypeName,
  definition: GraphqlDefinition,
): void => {
  const known = ctx.definitions.get(name.identity);
  if (!known) {
    ctx.definitions.set(name.identity, definition);
    return;
  }
  const [first, second] = [propertyNames(known), propertyNames(definition)];
  if (isSameSet(first, second)) return;
  throw new Error(
    `GraphQL type ${labelOf(name)} is one declaration with two different sets of properties, ${describeShape(first)} and ${describeShape(second)}. Declare each as its own type.`,
  );
};

const partsOf = (type: GraphqlOutputTypeInfo): readonly GraphqlOutputTypeInfo[] =>
  match(type)
    .with({ kind: 'array' }, (t) => [t.items])
    .with({ kind: 'promise' }, (t) => [t.inner])
    .with({ kind: 'union' }, (t) => t.types)
    .with({ kind: 'object' }, (t) => t.properties.map((prop) => prop.type))
    .with({ kind: 'graphqlScalar' }, (t) => (t.replaces ? [t.replaces] : []))
    .otherwise(() => []);

/**
 * Records every declared type defined in `type`, so a reference to it resolves wherever it is
 * met, including a type that is defined under a position the SDL does not publish.
 * @throws {Error}
 */
export const rememberGraphqlDefinitions = (
  ctx: GraphqlTypeContext,
  type: GraphqlOutputTypeInfo,
): void => {
  if ((type.kind === 'object' || type.kind === 'union') && type.name) {
    rememberDefinition(ctx, type.name, type);
  }
  for (const part of partsOf(type)) rememberGraphqlDefinitions(ctx, part);
};

const renderType = (ref: GraphqlTypeRef): string => (ref.nullable ? ref.type : `${ref.type}!`);

const stringLiteralValues = (
  types: readonly GraphqlOutputTypeInfo[],
): readonly string[] | undefined => {
  const values = types.flatMap((type) =>
    type.kind === 'literal' && typeof type.value === 'string' ? [type.value] : [],
  );
  return values.length === types.length && values.length > 0 ? values : undefined;
};

// The declared type a return type resolves to once Promise, list and nullability are set aside.
const unwrapDeclaredType = (type: GraphqlOutputTypeInfo): GraphqlOutputTypeInfo => {
  if (type.kind === 'promise') return unwrapDeclaredType(type.inner);
  if (type.kind === 'array') return unwrapDeclaredType(type.items);
  if (type.kind !== 'union') return type;
  const nonNullish = type.types.filter((member) => !isNullish(member));
  const single = nonNullish.length === 1 ? nonNullish[0] : undefined;
  return single ? unwrapDeclaredType(single) : type;
};

export const declaredObjectName = (type: GraphqlOutputTypeInfo): TypeName | undefined => {
  const declared = unwrapDeclaredType(type);
  return declared.kind === 'object' || declared.kind === 'reference' ? declared.name : undefined;
};

export const isUnionType = (type: GraphqlOutputTypeInfo): boolean =>
  unwrapDeclaredType(type).kind === 'union';

// Enums are named by the path that reaches them; at a root that path is the alias itself.
export const declaredEnumName = (type: GraphqlOutputTypeInfo): string | undefined => {
  const declared = unwrapDeclaredType(type);
  if (declared.kind !== 'union' || !declared.name) return undefined;
  return stringLiteralValues(declared.types) ? declared.name.name : undefined;
};

/** @throws {Error} */
const enumValues = (name: string, literals: readonly string[]): ReadonlyMap<string, string> => {
  const literalOf = new Map<string, string>();
  for (const literal of literals) {
    const value = toEnumValue(literal);
    const taken = literalOf.get(value);
    if (taken !== undefined && taken !== literal) {
      throw new Error(
        `GraphQL enum ${name} cannot hold both ${JSON.stringify(taken)} and ${JSON.stringify(literal)}: both become the value ${value}`,
      );
    }
    literalOf.set(value, literal);
  }
  return new Map(literals.map((literal) => [literal, toEnumValue(literal)]));
};

/** @throws {Error} */
const convertEnum = (
  literals: readonly string[],
  ctx: GraphqlTypeContext,
  site: Site,
): GraphqlTypeRef => {
  const name = toGraphqlTypeName(site.nameHint ?? 'GraphqlEnum');
  claimGraphqlTypeName(ctx.registry, name, { kind: 'enum', values: enumValues(name, literals) });
  return { type: name, nullable: false, enum: { name, listed: false } };
};

/** @throws {Error} */
const convertScalar = (type: GraphqlScalarTypeInfo, ctx: GraphqlTypeContext): GraphqlTypeRef => {
  const name = toGraphqlTypeName(type.name);
  claimGraphqlTypeName(ctx.registry, name, {
    kind: 'scalar',
    ref: type.ref,
    scalar: type.scalar,
    declaration: type.declaration,
  });
  return { type: name, nullable: false };
};

// The runtime converts an enum value in place or across the items of one list. A value nested
// in a list of lists would reach GraphQL unconverted and fail there.
/** @throws {Error} */
const convertArray = (
  type: GraphqlOutputTypeInfo & { kind: 'array' },
  ctx: GraphqlTypeContext,
  site: Site,
): GraphqlTypeRef => {
  const inner = convert(type.items, ctx, site);
  if (inner.enum?.listed) {
    throw new Error(
      `GraphQL enum ${inner.enum.name} at ${site.path} is nested in a list of lists, which the runtime does not convert. Return a single list of the enum.`,
    );
  }
  return {
    type: `[${renderType(inner)}]`,
    nullable: false,
    ...(inner.enum ? { enum: { name: inner.enum.name, listed: true } } : {}),
  };
};

/** @throws {Error} */
const addField = (
  ctx: GraphqlTypeContext,
  objectName: string,
  owner: ObjectOwner,
  prop: GraphqlPropertyInfo,
  site: Site,
): void => {
  if (isInternalBrandProperty(prop.name)) return;
  if (!GRAPHQL_NAME_PATTERN.test(prop.name)) {
    throw new Error(`Invalid GraphQL field name: ${objectName}.${prop.name}`);
  }
  const ref = convert(prop.type, ctx, site);
  const rendered = renderType({ ...ref, nullable: ref.nullable || prop.optional });
  const existing = owner.fields.get(prop.name);
  if (existing !== undefined && existing !== rendered) {
    throw new Error(`Duplicate GraphQL field with incompatible type: ${objectName}.${prop.name}`);
  }
  owner.fields.set(prop.name, rendered);
  recordGraphqlEnumField(ctx, objectName, prop.name, ref);
};

/** @throws {Error} */
const defineFields = (
  ctx: GraphqlTypeContext,
  objectName: string,
  owner: ObjectOwner,
  type: GraphqlObjectTypeInfo,
  path: string,
): void => {
  for (const prop of type.properties) {
    addField(ctx, objectName, owner, prop, {
      nameHint: `${objectName}${toPascalCase(prop.name)}`,
      path: `${path}.${prop.name}`,
    });
  }
  if (owner.fields.size === 0) {
    throw new Error(
      `GraphQL object type ${objectName} at ${path} has no fields: ${owner.declared?.label ?? 'the object type'} declares no property that GraphQL can publish`,
    );
  }
};

const objectOwner = (type: GraphqlObjectTypeInfo): ObjectOwner => ({
  kind: 'object',
  declared: type.name && declaredType(type.name),
  properties: propertyNames(type),
  fields: new Map(),
});

/** @throws {Error} */
const claimObject = (
  ctx: GraphqlTypeContext,
  name: string,
  candidate: ObjectOwner,
): { readonly object: ObjectOwner; readonly created: boolean } => {
  const holder = claimGraphqlTypeName(ctx.registry, name, candidate);
  return holder?.kind === 'object'
    ? { object: holder, created: false }
    : { object: candidate, created: true };
};

// A declared type takes its own name when it is generic or sits where no path leads to it (a
// root return, a union member or a field method's return); other nested objects are named by the
// path that reaches them.
/** @throws {Error} */
const objectName = (type: GraphqlObjectTypeInfo, site: Site): string => {
  const pathNamed = type.name === undefined || type.name.typeArguments.length === 0;
  if (site.nameHint !== undefined && pathNamed) return toGraphqlTypeName(site.nameHint);
  if (type.name) return nameGraphqlType(type.name);
  throw new Error('Anonymous object GraphQL output requires a name hint');
};

// A type nested in itself would be named by a path that never ends, so while a declared type is
// being defined its inner occurrences take the name it is defined under.
/** @throws {Error} */
const defineOpen = (
  ctx: GraphqlTypeContext,
  name: string,
  owner: ObjectOwner,
  type: GraphqlObjectTypeInfo,
  path: string,
): void => {
  const identity = type.name?.identity;
  if (identity === undefined) {
    defineFields(ctx, name, owner, type, path);
    return;
  }
  ctx.open.set(identity, name);
  defineFields(ctx, name, owner, type, path);
  ctx.open.delete(identity);
};

/** @throws {Error} */
const convertObject = (
  type: GraphqlObjectTypeInfo,
  ctx: GraphqlTypeContext,
  site: Site,
): GraphqlTypeRef => {
  const open = type.name && ctx.open.get(type.name.identity);
  if (open !== undefined) return { type: open, nullable: false };
  const name = objectName(type, site);
  const owner = claimObject(ctx, name, objectOwner(type));
  // A declared type is defined the first time its identity is met under a name and never walked
  // again under that name.
  if (owner.created || !owner.object.declared) {
    defineOpen(ctx, name, owner.object, type, site.path);
  }
  return { type: name, nullable: false };
};

const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const publishedProperties = (member: GraphqlObjectTypeInfo): readonly GraphqlPropertyInfo[] =>
  member.properties.filter((prop) => !isInternalBrandProperty(prop.name));

// The runtime picks the member whose listed fields are all own properties of the value. Only a
// field every value of the member owns can be listed: not an optional one, not an accessor, which
// lives on the prototype, and not one a @ResolveField adds, which the value never has.
const identifyingFields = (member: GraphqlObjectTypeInfo): readonly string[] =>
  publishedProperties(member)
    .filter((prop) => !prop.optional && prop.accessor !== true)
    .map((prop) => prop.name);

// Every property a value of the member may own. An accessor counts: a plain object typed as a
// class carries it as an own property.
const possibleFields = (member: GraphqlObjectTypeInfo): readonly string[] =>
  publishedProperties(member).map((prop) => prop.name);

const describeMember = (member: GraphqlObjectTypeInfo): string => member.name?.text ?? '{ ... }';

// Simulates the runtime predicate: a value of one member must not also satisfy another member.
/** @throws {Error} */
const assertDistinguishableMembers = (
  union: TypeName,
  members: readonly GraphqlObjectTypeInfo[],
): void => {
  for (const value of members) {
    const possible = new Set(possibleFields(value));
    const other = members.find(
      (candidate) =>
        candidate !== value && identifyingFields(candidate).every((field) => possible.has(field)),
    );
    if (!other) continue;
    const fields = identifyingFields(other);
    throw new Error(
      `GraphQL union ${union.text} cannot tell ${describeMember(value)} from ${describeMember(other)}: a value of ${describeMember(value)} can have every field that identifies ${describeMember(other)} (${fields.length > 0 ? fields.join(', ') : 'none'}). The runtime picks the member whose required fields are all own properties of the value, so give each member a required field that no other member declares.`,
    );
  }
};

const objectMember = (
  member: GraphqlOutputTypeInfo,
  ctx: GraphqlTypeContext,
): GraphqlObjectTypeInfo | undefined => {
  const resolved = member.kind === 'reference' ? ctx.definitions.get(member.name.identity) : member;
  return resolved?.kind === 'object' ? resolved : undefined;
};

/** @throws {Error} */
const convertUnionMember = (
  member: GraphqlObjectTypeInfo,
  union: TypeName,
  ctx: GraphqlTypeContext,
  path: string,
): { readonly name: string; readonly fields: readonly string[] } => {
  if (!member.name) {
    throw new Error(
      `GraphQL union ${union.name} has a member without a name. Declare every member as a named type.`,
    );
  }
  const { type } = convertObject(member, ctx, { nameHint: undefined, path });
  return { name: type, fields: identifyingFields(member) };
};

/** @throws {Error} */
const convertObjectUnion = (
  type: GraphqlUnionTypeInfo,
  members: readonly GraphqlOutputTypeInfo[],
  ctx: GraphqlTypeContext,
  path: string,
): GraphqlTypeRef => {
  const objects = members.flatMap((member) => objectMember(member, ctx) ?? []);
  if (objects.length !== members.length) {
    throw new Error(
      `Unsupported GraphQL output union at ${path}: a union must be a nullable value, a union of string literals, or a union of named object types`,
    );
  }
  const union = type.name;
  if (!union) {
    throw new Error(
      `GraphQL union ${objects.map(describeMember).join(' | ')} has no name. Declare it as a type alias (type X = A | B) and return the alias.`,
    );
  }
  const name = nameGraphqlType(union);
  const candidate: UnionOwner = {
    kind: 'union',
    declared: declaredType(union),
    members: new Map(),
  };
  if (claimGraphqlTypeName(ctx.registry, name, candidate)) return { type: name, nullable: false };
  assertDistinguishableMembers(union, objects);
  const converted = objects
    .map((member) => convertUnionMember(member, union, ctx, path))
    .toSorted((a, b) => compareCodeUnits(a.name, b.name));
  for (const member of converted) candidate.members.set(member.name, member.fields);
  return { type: name, nullable: false };
};

/** @throws {Error} */
const convertUnionMembers = (
  type: GraphqlUnionTypeInfo,
  members: readonly GraphqlOutputTypeInfo[],
  ctx: GraphqlTypeContext,
  site: Site,
): GraphqlTypeRef => {
  const literals = stringLiteralValues(members);
  if (literals) return convertEnum(literals, ctx, site);
  if (isBooleanLiterals(members)) return { type: 'Boolean', nullable: false };
  const [single] = members;
  if (!single) throw new Error(`Bare null GraphQL output type at ${site.path} is not supported`);
  if (members.length === 1) return convert(single, ctx, site);
  return convertObjectUnion(type, members, ctx, site.path);
};

/** @throws {Error} */
const convertUnion = (
  type: GraphqlUnionTypeInfo,
  ctx: GraphqlTypeContext,
  site: Site,
): GraphqlTypeRef => {
  const members = type.types.filter((member) => !isNullish(member));
  const ref = convertUnionMembers(type, members, ctx, site);
  return { ...ref, nullable: ref.nullable || members.length !== type.types.length };
};

/** @throws {Error} */
const convertPrimitive = (type: TypeInfo & { kind: 'primitive' }): GraphqlTypeRef => {
  if (isNullish(type)) {
    throw new Error(`Bare ${type.type} GraphQL output type is not supported`);
  }
  const mapped = GRAPHQL_PRIMITIVE_NAMES[type.type];
  if (!mapped) throw new Error(`Unsupported GraphQL primitive output type: ${type.type}`);
  return { type: mapped, nullable: false };
};

const convertLiteral = (type: TypeInfo & { kind: 'literal' }): GraphqlTypeRef => {
  if (typeof type.value === 'string') return { type: 'String', nullable: false };
  if (typeof type.value === 'number') return { type: 'Float', nullable: false };
  return { type: 'Boolean', nullable: false };
};

/** @throws {Error} */
const convertReference = (name: TypeName, ctx: GraphqlTypeContext, site: Site): GraphqlTypeRef => {
  const definition = ctx.definitions.get(name.identity);
  if (!definition) {
    throw new Error(`GraphQL type ${labelOf(name)} at ${site.path} is referenced but not defined`);
  }
  return convert(definition, ctx, site);
};

const referTo = (name: string, ctx: GraphqlTypeContext): GraphqlTypeRef => {
  const type = toGraphqlTypeName(name);
  ctx.referencedTypes.add(type);
  return { type, nullable: false };
};

/** @throws {Error} */
function convert(type: GraphqlOutputTypeInfo, ctx: GraphqlTypeContext, site: Site): GraphqlTypeRef {
  return match(type)
    .with({ kind: 'graphqlScalar' }, (t) => convertScalar(t, ctx))
    .with({ kind: 'primitive' }, convertPrimitive)
    .with({ kind: 'literal' }, convertLiteral)
    .with({ kind: 'array' }, (t) => convertArray(t, ctx, site))
    .with({ kind: 'object' }, (t) => convertObject(t, ctx, site))
    .with({ kind: 'union' }, (t) => convertUnion(t, ctx, site))
    .with({ kind: 'promise' }, (t) => convert(t.inner, ctx, site))
    .with({ kind: 'reference' }, (t) => convertReference(t.name, ctx, site))
    .with({ kind: 'named' }, { kind: 'ref' }, (t) => referTo(t.name, ctx))
    .with({ kind: 'typeParameter' }, (t) => {
      throw new Error(
        `GraphQL output type at ${site.path} is the type parameter ${t.name}, which is not resolved to a concrete type. Return a concrete type instead.`,
      );
    })
    .with({ kind: 'unbounded' }, (t) => {
      throw new Error(
        `GraphQL output type ${t.text} at ${site.path} is nested inside itself too deeply to expand: a generic type that passes a new type argument to itself produces a new type at every level. Return a type that refers back to itself instead.`,
      );
    })
    .with({ kind: 'unknown' }, () => {
      throw new Error(`Unsupported GraphQL unknown output type at ${site.path}`);
    })
    .exhaustive();
}

/** @throws {Error} */
export const convertTypeInfoToGraphqlRef = (
  type: GraphqlOutputTypeInfo,
  ctx: GraphqlTypeContext,
  nameHint?: string,
  path: string = nameHint ?? 'the output type',
): GraphqlTypeRef => {
  rememberGraphqlDefinitions(ctx, type);
  return convert(type, ctx, { nameHint, path });
};

// Records which enum a field holds, so the generated runtime can convert resolver return values
// (e.g. 'low_stock' -> LOW_STOCK). Root fields and object fields are recorded alike, from the
// same conversion that wrote their SDL type.
export const recordGraphqlEnumField = (
  ctx: GraphqlTypeContext,
  objectName: string,
  fieldName: string,
  ref: GraphqlTypeRef,
): void => {
  if (!ref.enum) return;
  const fields = ctx.enumFields.get(objectName) ?? new Map<string, string>();
  fields.set(fieldName, ref.enum.name);
  ctx.enumFields.set(objectName, fields);
};

const GRAPHQL_NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/;

/**
 * Adds a field that a resolver method supplies to the object type that publishes `parent`.
 * Returns that object's name, or undefined while no output field has defined the type.
 * @throws {Error}
 */
export const addGraphqlResolverField = (
  ctx: GraphqlTypeContext,
  parent: TypeName,
  fieldName: string,
  type: GraphqlOutputTypeInfo,
  enumName: string | undefined,
): string | undefined => {
  const name = nameGraphqlType(parent);
  if (!ctx.registry.has(name)) return undefined;
  const owner = claimObject(ctx, name, {
    kind: 'object',
    declared: declaredType(parent),
    properties: [],
    fields: new Map(),
  });
  rememberGraphqlDefinitions(ctx, type);
  addField(
    ctx,
    name,
    owner.object,
    { name: fieldName, type, optional: false },
    {
      nameHint:
        enumName ?? (declaredObjectName(type) ? undefined : `${name}${toPascalCase(fieldName)}`),
      path: `${name}.${fieldName}`,
    },
  );
  return name;
};

const printObject = ([name, owner]: [string, ObjectOwner]): string => {
  const fields = [...owner.fields].map(([field, type]) => `  ${field}: ${type}`);
  return `type ${name} {\n${fields.join('\n')}\n}`;
};

const printEnum = ([name, owner]: [string, EnumOwner]): string => {
  const values = [...owner.values.values()].map((value) => `  ${value}`);
  return `enum ${name} {\n${values.join('\n')}\n}`;
};

const printUnion = ([name, owner]: [string, UnionOwner]): string =>
  `union ${name} = ${[...owner.members.keys()].join(' | ')}`;

/** @throws {Error} */
export const renderGraphqlDefinitions = (ctx: GraphqlTypeContext): readonly string[] => {
  for (const name of ctx.referencedTypes) {
    const kind = ctx.registry.get(name)?.kind;
    if (kind !== 'object' && kind !== 'enum' && kind !== 'scalar') {
      throw new Error(`Unregistered GraphQL type referenced: ${name}`);
    }
  }
  const owners = graphqlTypeOwners(ctx.registry);
  return [
    ...owners.scalars.map(([name]) => `scalar ${name}`),
    ...owners.objects.map(printObject),
    ...owners.enums.map(printEnum),
    ...owners.unions.map(printUnion),
  ];
};

type GraphqlRuntimeTypes = {
  readonly enumFields: Record<string, Record<string, Readonly<Record<string, string>>>>;
  readonly scalarRefs: Record<string, GraphqlScalarRef>;
  readonly scalars: Record<string, AnyGqlScalar>;
  readonly unions: Record<string, Record<string, string[]>>;
};

/** What the generated runtime needs to know about the types, read from the same registry. */
export const buildGraphqlRuntimeTypes = (ctx: GraphqlTypeContext): GraphqlRuntimeTypes => {
  const owners = graphqlTypeOwners(ctx.registry);
  const enums = new Map(owners.enums);
  return {
    enumFields: Object.fromEntries(
      [...ctx.enumFields].map(([objectName, fields]) => [
        objectName,
        Object.fromEntries(
          [...fields].map(([fieldName, enumName]) => [
            fieldName,
            Object.fromEntries(enums.get(enumName)?.values ?? []),
          ]),
        ),
      ]),
    ),
    scalarRefs: Object.fromEntries(owners.scalars.map(([name, owner]) => [name, owner.ref])),
    scalars: Object.fromEntries(owners.scalars.map(([name, owner]) => [name, owner.scalar])),
    unions: Object.fromEntries(
      owners.unions.map(([name, owner]) => [
        name,
        Object.fromEntries([...owner.members].map(([member, fields]) => [member, [...fields]])),
      ]),
    ),
  };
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
