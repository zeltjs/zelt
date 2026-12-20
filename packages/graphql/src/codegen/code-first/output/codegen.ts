import type { TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import { isPublicName } from '../../../runtime/names/main';
import { isTypename } from '../../../runtime/union/main';
import type { GraphqlModelScalar, GraphqlOutputValue } from '../../../runtime/value/main';
import { isNullableOutput, outputBase, renderOutputValue } from '../../../runtime/value/main';
import type { Definitions } from './definitions.lib';
import {
  claimDefinition,
  createDefinitions,
  renderDefinitions,
  toGraphqlTypeName,
  toPascalCase,
} from './definitions.lib';
import type { OutputGraph } from './main';
import { createOutputGraph, MAX_OBJECT_TYPES } from './main';
import type {
  GraphqlBaseOutput,
  GraphqlObjectOutput,
  GraphqlOutput,
  GraphqlUnionMember,
  GraphqlUnionOutput,
} from './output.types';
import { fromTypeInfo } from './type-info.lib';

type GraphqlTypeRef<T = GraphqlOutputValue> = {
  readonly value: T;
};

type BaseRef = GraphqlTypeRef<GraphqlOutputValue['type']>;
export type GraphqlTypeContext = {
  readonly definitions: Definitions;
  readonly referenceTypes: Map<string, string>;
  readonly modelReferences: Map<import('typescript').Type, string>;
  readonly objectNames: Map<GraphqlObjectOutput, string>;
  readonly registeredScalars: ReadonlySet<string>;
  readonly outputTypes: OutputGraph;
  /** Objects whose fields are not converted yet; converting them in a loop keeps the stack flat. */
  readonly pendingObjects: PendingObject[];
  readonly unionMembers: Map<object, Pick<GraphqlUnionMember, 'name' | 'typename'>>;
  readonly referencedTypes: Set<string>;
};

type PendingObject = {
  readonly name: string;
  readonly fields: GraphqlObjectOutput['fields'];
  readonly resolved: Map<string, GraphqlOutputValue>;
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
  referenceTypes: new Map(),
  modelReferences: new Map(),
  objectNames: new Map(),
  registeredScalars,
  outputTypes: createOutputGraph(),
  pendingObjects: [],
  unionMembers: new Map(),
  referencedTypes: new Set(),
});

/** @throws {Error} */
export const registerModel = (
  ctx: GraphqlTypeContext,
  target: import('typescript').Type,
  name: string,
): void => {
  if (ctx.modelReferences.get(target) === name) return;
  const existing = ctx.definitions.get(name);
  if (existing?.kind === 'model') throw new Error(`another model type is already named ${name}`);
  if (existing)
    throw new Error(
      `GraphQL type name conflict: ${name} is used as both ${existing.kind} and model`,
    );
  ctx.definitions.set(name, { kind: 'model' });
  ctx.modelReferences.set(target, name);
};

const scalarRef = (name: GraphqlModelScalar): BaseRef => ({
  value: { kind: 'scalar', name },
});

/** @throws {Error} */
const ensureEnum = (
  ctx: GraphqlTypeContext,
  type: Extract<GraphqlBaseOutput, { kind: 'enum' }>,
  hint: string | undefined,
): BaseRef => {
  const { name: enumName, fresh } = claimDefinition(ctx.definitions, type, hint ?? 'GraphqlEnum');
  if (fresh)
    ctx.definitions.set(enumName, {
      kind: 'enum',
      source: type.source,
      values: [...type.values].sort(),
    });
  return { value: { kind: 'enum', name: enumName } };
};

/**
 * Scalar names are used as written: renaming would split the name between the type, the schema
 * and the registration.
 * @throws {Error}
 */
const ensureScalar = (ctx: GraphqlTypeContext, name: string): BaseRef => {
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

/**
 * A declared object is defined once and referenced everywhere. An anonymous object is defined at
 * each position it occurs, named by that position, except where it refers back to itself.
 * @throws {Error}
 */
const defineObject = (
  type: GraphqlObjectOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): string => {
  const recursive = ctx.objectNames.get(type);
  if (recursive) return recursive;
  const { name, fresh } = claimDefinition(ctx.definitions, type, nameHint);
  if (fresh) {
    if (ctx.objectNames.size >= MAX_OBJECT_TYPES)
      throw new Error(`GraphQL schema exceeds ${MAX_OBJECT_TYPES} object types at ${name}`);
    ctx.objectNames.set(type, name);
    const fields = new Map<string, GraphqlOutputValue>();
    ctx.definitions.set(name, { kind: 'object', source: type.source, fields });
    ctx.pendingObjects.push({
      name,
      fields: type.fields,
      resolved: fields,
    });
  }
  return name;
};

/** @throws {Error} */
const definePendingObjects = (ctx: GraphqlTypeContext): void => {
  for (const next of ctx.pendingObjects) {
    for (const field of next.fields) {
      if (isTypename(field.name)) continue;
      if (!isPublicName(field.name))
        throw new Error(`Invalid GraphQL field name: ${next.name}.${field.name}`);
      const ref = convertField(ctx, next.name, field.name, field.type);
      if (next.resolved.has(field.name))
        throw new Error(`Duplicate GraphQL field: ${next.name}.${field.name}`);
      next.resolved.set(field.name, ref.value);
    }
  }
  ctx.pendingObjects.length = 0;
};

/** @throws {Error} */
const registerMembers = (
  ctx: GraphqlTypeContext,
  union: string,
  members: readonly GraphqlUnionMember[],
): string[] => {
  const names = new Set<string>();
  // The first matching check wins, so order by public names, independent of TS allocation order.
  const ordered = members
    .map((member) => ({ member, name: toGraphqlTypeName(member.name) }))
    .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  for (const { member } of ordered) {
    const name = defineObject(member, ctx, undefined);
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
): BaseRef => {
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
  { type, nullable, undefinable }: GraphqlOutput,
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): GraphqlTypeRef => {
  const ref = convertBase(type, ctx, nameHint);
  return { value: { type: ref.value, nullable, undefinable } };
};

/** @throws {Error} */
const convertBase = (
  type: GraphqlOutput['type'],
  ctx: GraphqlTypeContext,
  nameHint: string | undefined,
): BaseRef =>
  match(type)
    .returnType<BaseRef>()
    .with({ kind: 'scalar' }, (t) => scalarRef(t.name))
    .with({ kind: 'modelRef' }, ({ target, name }) => {
      registerModel(ctx, target, name);
      return { value: { kind: 'modelRef', name } };
    })
    .with({ kind: 'graphqlScalar' }, (t) => ensureScalar(ctx, t.name))
    .with({ kind: 'enum' }, (t) => ensureEnum(ctx, t, nameHint))
    .with({ kind: 'array' }, (t) => {
      const inner = convertType(t.item, ctx, nameHint);
      return {
        value: { kind: 'array', item: inner.value },
      };
    })
    .with({ kind: 'object' }, (t) => ({
      value: { kind: 'object', name: defineObject(t, ctx, nameHint) },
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
  const ref = convertType(type, ctx, nameHint);
  definePendingObjects(ctx);
  return ref;
};

/** @throws {Error} */
const convertField = (
  ctx: GraphqlTypeContext,
  owner: string,
  field: string,
  type: GraphqlOutput,
  hint?: string,
): GraphqlTypeRef => {
  const ref = convertType(type, ctx, hint ?? owner + toPascalCase(field));
  if (outputBase(ref.value).kind === 'modelRef' && ctx.definitions.get(owner)?.kind !== 'model')
    ctx.referenceTypes.set(`${owner}.${field}`, renderOutputValue(ref.value));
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
  const ref = convertField(ctx, owner, field, type, hint);
  definePendingObjects(ctx);
  return ref;
};

/** @throws {Error} */
export const renderGraphqlDefinitions = (ctx: GraphqlTypeContext): readonly string[] => {
  return renderDefinitions(ctx.definitions, ctx.referencedTypes);
};

/** @throws {Error} */
export const typeInfoToGraphqlType = (type: TypeInfo, nameHint?: string): GraphqlTypeResult => {
  const ctx = createGraphqlTypeContext();
  const ref = convertOutput(fromTypeInfo(type), ctx, nameHint);
  return {
    type: renderOutputValue(ref.value),
    nullable: isNullableOutput(ref.value),
    definitions: renderGraphqlDefinitions(ctx),
  };
};
