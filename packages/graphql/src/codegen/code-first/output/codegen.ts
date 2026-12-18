import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { GraphqlModelScalar, GraphqlModelValue } from '../../../runtime/model.types';
import { renderOutputValue } from '../../../runtime/model.types';
import { isPublicName } from '../names/main';
import type { Definitions } from './definitions.lib';
import {
  claimDefinition,
  createDefinitions,
  renderDefinitions,
  toGraphqlTypeName,
  toPascalCase,
} from './definitions.lib';
import type { OutputCache } from './main';
import { createOutputCache, MAX_OBJECT_TYPES } from './main';
import type {
  GraphqlNullableOutput,
  GraphqlObjectOutput,
  GraphqlOutput,
  GraphqlUnionMember,
  GraphqlUnionOutput,
} from './output.types';
import { fromTypeInfo } from './type-info.lib';

type GraphqlTypeRef = {
  readonly value: GraphqlModelValue;
  readonly enumValues?: readonly string[];
};

export type GraphqlTypeContext = {
  readonly definitions: Definitions;
  objectCount: number;
  readonly registeredScalars: ReadonlySet<string>;
  readonly outputTypes: OutputCache;
  /** Objects whose fields are not converted yet; converting them in a loop keeps the stack flat. */
  readonly pendingObjects: PendingObject[];
  readonly unionMembers: Map<object, Pick<GraphqlUnionMember, 'name' | 'typename'>>;
  readonly enumFields: Map<string, Map<string, Readonly<Record<string, string>>>>;
  readonly referencedTypes: Set<string>;
};

/** The objects enclosing a position, so a recursive anonymous object refers back to itself. */
type Enclosing =
  | { readonly source: object; readonly name: string; readonly outer: Enclosing }
  | undefined;

type PendingObject = {
  readonly name: string;
  readonly fields: GraphqlObjectOutput['fields'];
  readonly resolved: Map<string, GraphqlModelValue>;
  readonly enclosing: Enclosing;
};

const enclosingName = (enclosing: Enclosing, source: object): string | undefined => {
  for (let scope = enclosing; scope; scope = scope.outer)
    if (scope.source === source) return scope.name;
  return undefined;
};

export type GraphqlTypeResult = {
  readonly type: string;
  readonly nullable: boolean;
  readonly definitions: readonly string[];
};

export const createGraphqlTypeContext = (
  registeredScalars: ReadonlySet<string> = new Set(),
): GraphqlTypeContext => ({
  definitions: createDefinitions(),
  objectCount: 0,
  registeredScalars,
  outputTypes: createOutputCache(),
  pendingObjects: [],
  unionMembers: new Map(),
  enumFields: new Map(),
  referencedTypes: new Set(),
});

const scalarRef = (name: GraphqlModelScalar): GraphqlTypeRef => ({
  value: { kind: 'scalar', name },
});

const isInternalProperty = (name: string): boolean => name === '__typename';

const toEnumValue = (value: string): string => {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const name = normalized.length > 0 ? normalized : 'VALUE';
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
};

/** @throws {Error} */
const ensureEnum = (
  ctx: GraphqlTypeContext,
  type: Extract<GraphqlOutput, { kind: 'enum' }>,
  hint: string | undefined,
): GraphqlTypeRef => {
  const { name: enumName, fresh } = claimDefinition(ctx.definitions, type, hint ?? 'GraphqlEnum');
  const { values } = type;
  if (!fresh) return { value: { kind: 'enum', name: enumName }, enumValues: values };
  const enumValues = values.map(toEnumValue);
  if (new Set(enumValues).size !== enumValues.length)
    throw new Error(
      `Duplicate GraphQL enum value in ${enumName} after normalization: ${enumValues.join(', ')}`,
    );
  ctx.definitions.set(enumName, { kind: 'enum', source: type.source, values: enumValues });
  return {
    value: { kind: 'enum', name: enumName },
    enumValues: values,
  };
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
  const holder = ctx.definitions.get(name);
  if (holder !== undefined && holder.kind !== 'scalar') {
    throw new Error(
      `GraphQL type name conflict: ${name} is used as both ${holder.kind} and scalar`,
    );
  }
  ctx.definitions.set(name, { kind: 'scalar' });
  return { value: { kind: 'customScalar', name } };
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

/**
 * A declared object is defined once and referenced everywhere. An anonymous object is defined at
 * each position it occurs, named by that position, except where it refers back to itself.
 * @throws {Error}
 */
const defineObject = (
  type: GraphqlObjectOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
  enclosing: Enclosing,
): string => {
  const recursive = !type.name && enclosingName(enclosing, type.source);
  if (recursive) return recursive;
  const { name, fresh } = claimDefinition(ctx.definitions, type, nameHint);
  if (fresh) {
    if (ctx.objectCount >= MAX_OBJECT_TYPES)
      throw new Error(`GraphQL schema exceeds ${MAX_OBJECT_TYPES} object types at ${name}`);
    ctx.objectCount++;
    const fields = new Map<string, GraphqlModelValue>();
    ctx.definitions.set(name, { kind: 'object', source: type.source, fields });
    ctx.pendingObjects.push({
      name,
      fields: type.fields,
      resolved: fields,
      // A named definition owns its fields regardless of the path that discovered it.
      enclosing: type.name ? undefined : { source: type.source, name, outer: enclosing },
    });
  }
  return name;
};

/** @throws {Error} */
const definePendingObjects = (ctx: GraphqlTypeContext): void => {
  for (const next of ctx.pendingObjects) {
    for (const field of next.fields) {
      if (isInternalProperty(field.name)) continue;
      if (!isPublicName(field.name))
        throw new Error(`Invalid GraphQL field name: ${next.name}.${field.name}`);
      const ref = convertField(
        ctx,
        next.name,
        field.name,
        field.type,
        next.name + toPascalCase(field.name),
        next.enclosing,
      );
      if (next.resolved.has(field.name))
        throw new Error(`Duplicate GraphQL field: ${next.name}.${field.name}`);
      next.resolved.set(field.name, ref.value);
    }
  }
  ctx.pendingObjects.length = 0;
};

// GraphQL has one nullable marker, while provider validation distinguishes null from undefined.
const wrapNullable = (
  ref: GraphqlTypeRef,
  accepts: GraphqlNullableOutput['accepts'],
): GraphqlTypeRef => {
  const inner: GraphqlModelValue =
    accepts === 'undefined' ? ref.value : { kind: 'nullable', inner: ref.value };
  return { ...ref, value: accepts === 'null' ? inner : { kind: 'optional', inner } };
};

/** @throws {Error} */
const registerMembers = (
  ctx: GraphqlTypeContext,
  union: string,
  members: readonly GraphqlUnionMember[],
): string[] => {
  const names = new Set<string>();
  for (const member of members) {
    const name = defineObject(member, ctx, undefined, undefined);
    if (names.has(name)) throw new Error(`union ${union} has two members named ${name}`);
    names.add(name);
    ctx.unionMembers.set(member.source, { name, typename: member.typename });
  }
  return [...names];
};

/** @throws {Error} */
const ensureUnion = (
  type: GraphqlUnionOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const { name: unionName, fresh } = claimDefinition(ctx.definitions, type, nameHint);
  if (fresh) {
    const members: string[] = [];
    ctx.definitions.set(unionName, { kind: 'union', source: type.source, members });
    members.push(...registerMembers(ctx, unionName, type.members));
  }
  return { value: { kind: 'object', name: unionName } };
};

/**
 * Maps an output whose GraphQL type is already decided; nothing here classifies a type again.
 * @throws {Error}
 */
const convertType = (
  type: GraphqlOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
  enclosing: Enclosing,
): GraphqlTypeRef =>
  match(type)
    .returnType<GraphqlTypeRef>()
    .with({ kind: 'nullable' }, (t) =>
      wrapNullable(convertType(t.inner, ctx, nameHint, enclosing), t.accepts),
    )
    .with({ kind: 'scalar' }, (t) => scalarRef(t.name))
    .with({ kind: 'graphqlScalar' }, (t) => ensureScalar(ctx, t.name))
    .with({ kind: 'enum' }, (t) => ensureEnum(ctx, t, nameHint))
    .with({ kind: 'list' }, (t) => {
      const inner = convertType(t.items, ctx, nameHint, enclosing);
      return {
        value: { kind: 'array', item: inner.value },
        ...(inner.enumValues && { enumValues: inner.enumValues }),
      };
    })
    .with({ kind: 'object' }, (t) => ({
      value: { kind: 'object', name: defineObject(t, ctx, nameHint, enclosing) },
    }))
    .with({ kind: 'union' }, (t) => ensureUnion(t, ctx, nameHint))
    .with({ kind: 'ref' }, (t) => {
      const name = toGraphqlTypeName(t.name);
      ctx.referencedTypes.add(name);
      return { value: { kind: 'object', name } };
    })
    .exhaustive();

/** @throws {Error} */
export const convertOutput = (
  type: GraphqlOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const ref = convertType(type, ctx, nameHint, undefined);
  definePendingObjects(ctx);
  return ref;
};

/** @throws {Error} */
const convertField = (
  ctx: GraphqlTypeContext,
  owner: string,
  field: string,
  type: GraphqlOutput,
  hint: string,
  enclosing: Enclosing,
): GraphqlTypeRef => {
  const ref = convertType(type, ctx, hint, enclosing);
  if (ref.enumValues) addEnumFieldMapping(ctx, owner, field, ref.enumValues);
  return ref;
};

/** @throws {Error} */
export const resolveOutputField = (
  ctx: GraphqlTypeContext,
  owner: string,
  field: string,
  type: GraphqlOutput,
  hint?: string,
): GraphqlTypeRef => {
  const ref = convertField(ctx, owner, field, type, hint ?? owner + toPascalCase(field), undefined);
  definePendingObjects(ctx);
  return ref;
};

/** @throws {Error} */
export const renderGraphqlDefinitions = (ctx: GraphqlTypeContext): readonly string[] => {
  for (const name of ctx.referencedTypes) {
    if (!ctx.definitions.has(name))
      throw new Error(`Unregistered GraphQL type referenced: ${name}`);
  }
  return renderDefinitions(ctx.definitions);
};

/** @throws {Error} */
export const typeInfoToGraphqlType = (type: TypeInfo, nameHint?: string): GraphqlTypeResult => {
  const ctx = createGraphqlTypeContext();
  const ref = convertOutput(fromTypeInfo(type), ctx, nameHint);
  return {
    type: renderOutputValue(ref.value),
    nullable: ref.value.kind === 'nullable' || ref.value.kind === 'optional',
    definitions: renderGraphqlDefinitions(ctx),
  };
};
