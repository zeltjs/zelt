import { getReferenceTypeArguments } from '@zeltjs/decorator-metadata/inspect';
import { MAX_GENERIC_EXPANSION_DEPTH } from './graphql-model-checker.lib';
import { toGraphqlTypeName, toPascalCase } from './graphql-name.lib';
import type {
  DeclaredGraphqlName,
  TsOutputReader,
  UnnamedMemberDescriptor,
} from './graphql-ts-name.lib';
import {
  genericBaseSymbolName,
  isGraphqlIdMarker,
  nameUnionMembers,
  readDeclaredGraphqlName,
} from './graphql-ts-name.lib';
import {
  isNullishFlag,
  readOutputTypeNode,
  unwrapArrayTypeNode,
} from './graphql-ts-output-node.lib';
import {
  collectValidObjectProperties,
  matchingPropertyTypeNode,
  validatePlainObjectShape,
} from './graphql-ts-output-property.lib';
import {
  isPureNumberBrand,
  isPureStringBrand,
  tryConvertScalarOrEnum,
} from './graphql-ts-output-scalar.lib';
import type {
  GraphqlTypeRef,
  GraphqlTypeRegistry,
  UnionMemberRegistration,
} from './graphql-type-registry.lib';
import {
  addFieldToObject,
  claimGraphqlObject,
  finalizeGraphqlUnion,
  recordGraphqlEnumField,
  renderGraphqlTypeRef,
  reserveGraphqlUnion,
  warnGraphqlWidening,
} from './graphql-type-registry.lib';
import {
  analyzeObjectUnionMember,
  assertUnionMembersDistinguishable,
} from './graphql-union-check.lib';

type TSType = import('typescript').Type;
type TSUnionType = import('typescript').UnionType;
type TSTypeNode = import('typescript').TypeNode;
type TSSymbol = import('typescript').Symbol;

export type OutputSite = {
  readonly nameHint: string;
  readonly path: string;
  readonly identity?: string | undefined;
};

export type TsOutputContext = {
  readonly reader: TsOutputReader;
  readonly registry: GraphqlTypeRegistry;
  readonly loadScalarArgumentNames: (typeNode: TSTypeNode | undefined) => Promise<void>;
  readonly resolveCustomScalar: (
    type: TSType,
    typeNode: TSTypeNode | undefined,
    path: string,
  ) => Promise<GraphqlTypeRef | undefined>;
};

type TraversalState = {
  readonly depth: number;
  readonly inlineStack: ReadonlySet<TSType>;
};

const INITIAL_TRAVERSAL: TraversalState = { depth: 0, inlineStack: new Set() };

/** @throws {Error} */
const rejectUnsupportedFlags = (type: TSType, path: string, reader: TsOutputReader): void => {
  const { flags } = type;
  const { TypeFlags } = reader.ts;
  const label = reader.checker.typeToString(type);
  if ((flags & TypeFlags.Any) !== 0) {
    throw new Error(`GraphQL output type 'any' at ${path} cannot be represented in SDL`);
  }
  if ((flags & TypeFlags.Unknown) !== 0) {
    throw new Error(`GraphQL output type 'unknown' at ${path} cannot be represented in SDL`);
  }
  if ((flags & (TypeFlags.Void | TypeFlags.Never)) !== 0) {
    throw new Error(`GraphQL output type '${label}' at ${path} cannot be represented in SDL`);
  }
  if ((flags & (TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) !== 0) {
    throw new Error(
      `Unsupported GraphQL primitive output type '${label}' at ${path}; register a custom gqlScalar if needed`,
    );
  }
  if ((flags & TypeFlags.TypeParameter) !== 0) {
    throw new Error(
      `Unresolved generic type parameter '${label}' at ${path} cannot be represented in GraphQL SDL`,
    );
  }
};

/** @throws {Error} */
const assertHomogeneousTuple = (
  type: TSType,
  elemType: TSType,
  path: string,
  reader: TsOutputReader,
): void => {
  const { checker, ts } = reader;
  for (const item of getReferenceTypeArguments(type, checker, ts)) {
    rejectUnsupportedFlags(item, path, reader);
    if (
      !checker.isTypeAssignableTo(item, elemType) ||
      !checker.isTypeAssignableTo(elemType, item)
    ) {
      throw new Error(
        `Heterogeneous tuple type '${checker.typeToString(type)}' at ${path} cannot be represented in GraphQL SDL`,
      );
    }
  }
};

/** @throws {Error} */
const convertTupleType = async (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const { reader, registry } = ctx;
  const elemType = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
  if (!elemType || (elemType.flags & reader.ts.TypeFlags.Never) !== 0) {
    throw new Error(
      `Empty tuple type '${reader.checker.typeToString(type)}' at ${site.path} cannot be represented in GraphQL SDL`,
    );
  }
  assertHomogeneousTuple(type, elemType, site.path, reader);
  const inner = await convertTsOutputTypeInternal(elemType, undefined, site, ctx, {
    depth: state.depth + 1,
    inlineStack: new Set([...state.inlineStack, type]),
  });
  const renderedList = `[${renderGraphqlTypeRef(inner)}]`;
  warnGraphqlWidening(
    registry,
    `TypeScript tuple type '${reader.checker.typeToString(type)}' at ${site.path} is widened to GraphQL list ${renderedList} in SDL`,
  );
  return {
    type: renderedList,
    nullable: false,
    ...(inner.enumMapping ? { enumMapping: inner.enumMapping } : {}),
  };
};

/** @throws {Error} */
const convertArrayType = async (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const elemType = ctx.reader.checker.getIndexTypeOfType(type, ctx.reader.ts.IndexKind.Number);
  if (!elemType) {
    throw new Error(`Cannot read array element type at ${site.path}`);
  }
  const elemNode = unwrapArrayTypeNode(typeNode, ctx.reader);
  const inner = await convertTsOutputTypeInternal(elemType, elemNode, site, ctx, {
    depth: state.depth + 1,
    inlineStack: new Set([...state.inlineStack, type]),
  });
  return {
    type: `[${renderGraphqlTypeRef(inner)}]`,
    nullable: false,
    ...(inner.enumMapping ? { enumMapping: inner.enumMapping } : {}),
  };
};

const isNonObjectSpecialType = (type: TSType, reader: TsOutputReader): boolean =>
  reader.readCustomScalarName?.(type) !== undefined ||
  isGraphqlIdMarker(type, reader) ||
  reader.checker.isArrayType(type) ||
  reader.checker.isTupleType(type) ||
  isPureStringBrand(type, reader) ||
  isPureNumberBrand(type, reader);

const isObjectCandidate = (type: TSType, reader: TsOutputReader): boolean => {
  if (reader.readModelName?.(type) !== undefined) return true;
  if (isNonObjectSpecialType(type, reader)) return false;
  if ((type.flags & reader.ts.TypeFlags.Object) !== 0) return true;
  return (
    type.isIntersection() &&
    type.types.every((part) => (part.flags & reader.ts.TypeFlags.Object) !== 0)
  );
};

const readUnionMemberDeclaredName = (member: TSType, reader: TsOutputReader) => {
  const modelName = reader.readModelName?.(member);
  if (modelName) {
    return {
      name: modelName,
      identity: `model:${modelName}`,
      label: modelName,
      baseName: modelName,
    };
  }
  return readDeclaredGraphqlName(member, undefined, reader);
};

/** @throws {Error} */
const assertAllObjectUnionMembers = (
  type: TSUnionType,
  path: string,
  reader: TsOutputReader,
): void => {
  for (const member of type.types) {
    if (!isObjectCandidate(member, reader)) {
      throw new Error(
        `GraphQL union '${reader.checker.typeToString(type)}' at ${path} mixes incompatible or non-object members and cannot be represented in SDL`,
      );
    }
  }
};

/** @throws {Error} */
const readUnionMember = (type: TSType, site: OutputSite, reader: TsOutputReader) => {
  const declared = readUnionMemberDeclaredName(type, reader);
  const label = declared?.label ?? reader.checker.typeToString(type);
  const analysis = analyzeObjectUnionMember(type, label, site.path, reader);
  const descriptor: UnnamedMemberDescriptor = {
    declaredName: declared?.name,
    baseName: genericBaseSymbolName(type, reader),
    fields: analysis.fields,
    literals: Object.fromEntries(
      [...analysis.discriminants].map(([key, entries]) => [key, entries.map(({ value }) => value)]),
    ),
  };
  return { type, analysis, descriptor };
};

/** @throws {Error} */
const registerUnionMembers = async (
  type: TSUnionType,
  name: string,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<readonly UnionMemberRegistration[]> => {
  const members = type.types.map((member) => readUnionMember(member, site, ctx.reader));
  assertUnionMembersDistinguishable(
    name,
    members.map(({ analysis }) => analysis),
    ctx.reader,
  );
  const names = nameUnionMembers(
    name,
    members.map(({ descriptor }) => descriptor),
  );
  const registrations: UnionMemberRegistration[] = [];
  for (const [index, member] of members.entries()) {
    const hint = names[index];
    if (hint === undefined) throw new Error(`Missing GraphQL union member name for ${name}`);
    const memberRef = await convertTsOutputTypeInternal(
      member.type,
      undefined,
      {
        nameHint: hint,
        path: `${site.path}|${hint}`,
        ...(site.identity !== undefined && { identity: `${site.identity}|${hint}` }),
      },
      ctx,
      state,
    );
    const { fields, literals } = member.descriptor;
    registrations.push({ name: memberRef.type, fields, literals });
  }
  return registrations;
};

const resolveOutputIdentity = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  reader: TsOutputReader,
) => {
  const declared = readDeclaredGraphqlName(type, typeNode, reader) ?? outerAlias;
  return declared
    ? { ...declared, isDeclared: true }
    : { name: site.nameHint, identity: site.identity, label: site.path, isDeclared: false };
};

/** @throws {Error} */
const convertObjectUnionType = async (
  type: TSUnionType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const target = resolveOutputIdentity(type, typeNode, outerAlias, site, ctx.reader);
  const { name, alreadyDefined } = reserveGraphqlUnion(
    ctx.registry,
    target.name,
    target.identity,
    target.label,
  );
  if (!alreadyDefined) {
    assertAllObjectUnionMembers(type, site.path, ctx.reader);
    const inlineStack = target.isDeclared
      ? new Set<TSType>()
      : new Set([...state.inlineStack, type]);
    const memberSite = { ...site, identity: target.identity };
    const registrations = await registerUnionMembers(type, name, memberSite, ctx, {
      depth: state.depth + 1,
      inlineStack,
    });
    finalizeGraphqlUnion(ctx.registry, name, registrations);
  }
  return { type: name, nullable: false };
};

/** @throws {Error} */
const populateObjectFields = async (
  claimed: import('./graphql-type-registry.lib').ClaimedObject,
  props: readonly TSSymbol[],
  site: OutputSite,
  ctx: TsOutputContext,
  nextState: TraversalState,
): Promise<void> => {
  const { reader, registry } = ctx;
  for (const prop of props) {
    const propName = prop.getName();
    const propType = reader.checker.getTypeOfSymbol(prop);
    const propNode = matchingPropertyTypeNode(prop, propType, reader);
    const optional = (prop.flags & reader.ts.SymbolFlags.Optional) !== 0;
    const propRef = await convertTsOutputTypeInternal(
      propType,
      propNode,
      {
        nameHint: `${claimed.name}${toPascalCase(propName)}`,
        path: `${site.path}.${propName}`,
      },
      ctx,
      nextState,
    );
    const rendered = renderGraphqlTypeRef({ ...propRef, nullable: propRef.nullable || optional });
    addFieldToObject(claimed.fields, claimed.name, propName, rendered);
    recordGraphqlEnumField(registry, claimed.name, propName, propRef.enumMapping);
  }
};

/** @throws {Error} */
const convertObjectType = async (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const { reader, registry } = ctx;
  validatePlainObjectShape(type, site.path, reader);

  const target = resolveOutputIdentity(type, typeNode, outerAlias, site, reader);
  const props = collectValidObjectProperties(
    type,
    toGraphqlTypeName(target.name),
    site.path,
    reader,
  );
  const claimed = claimGraphqlObject(registry, target.name, target.identity, target.label);

  if (!claimed.alreadyDefined) {
    const inlineStack = target.isDeclared
      ? new Set<TSType>()
      : new Set([...state.inlineStack, type]);
    await populateObjectFields(claimed, props, site, ctx, { depth: state.depth + 1, inlineStack });
  }

  return { type: claimed.name, nullable: false };
};

/** @throws {Error} */
const convertLeafOutputType = async (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): Promise<GraphqlTypeRef | undefined> => {
  const modelName = ctx.reader.readModelName?.(type);
  if (modelName) return { type: modelName, nullable: false };
  const customScalar = await ctx.resolveCustomScalar(type, typeNode, site.path);
  if (customScalar) return customScalar;
  if (isGraphqlIdMarker(type, ctx.reader)) return { type: 'ID', nullable: false };
  return tryConvertScalarOrEnum(type, typeNode, outerAlias, site, ctx);
};

/** @throws {Error} */
const convertCompositeOutputType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const { reader } = ctx;
  if (reader.checker.isTupleType(type)) return convertTupleType(type, site, ctx, state);
  if (reader.checker.isArrayType(type)) return convertArrayType(type, typeNode, site, ctx, state);
  if (type.isUnion()) {
    return convertObjectUnionType(type, typeNode, outerAlias, site, ctx, state);
  }
  if (isObjectCandidate(type, reader)) {
    return convertObjectType(type, typeNode, outerAlias, site, ctx, state);
  }
  throw new Error(
    `Unsupported GraphQL output type '${reader.checker.typeToString(type)}' at ${site.path}`,
  );
};

/** @throws {Error} */
const convertNonNullOutputType = async (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAlias: DeclaredGraphqlName | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  rejectUnsupportedFlags(type, site.path, ctx.reader);
  await ctx.loadScalarArgumentNames(typeNode);
  const leaf = await convertLeafOutputType(type, typeNode, outerAlias, site, ctx);
  if (leaf) return leaf;
  return convertCompositeOutputType(type, typeNode, outerAlias, site, ctx, state);
};

/** @throws {Error} */
const assertValidTraversal = (
  type: TSType,
  nonNull: TSType,
  site: OutputSite,
  reader: TsOutputReader,
  state: TraversalState,
): void => {
  if (state.depth > MAX_GENERIC_EXPANSION_DEPTH) {
    throw new Error(
      `GraphQL output type '${reader.checker.typeToString(type)}' at ${site.path} expands without bound`,
    );
  }
  if (state.inlineStack.has(type) || state.inlineStack.has(nonNull)) {
    throw new Error(
      `GraphQL output type '${reader.checker.typeToString(type)}' at ${site.path} recursively references itself without a declared object name`,
    );
  }
  if (isNullishFlag(type.flags, reader.ts)) {
    const kind = (type.flags & reader.ts.TypeFlags.Null) !== 0 ? 'null' : 'undefined';
    throw new Error(`Bare ${kind} GraphQL output type is not supported at ${site.path}`);
  }
};

/** @throws {Error} */
const convertTsOutputTypeInternal = async (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): Promise<GraphqlTypeRef> => {
  const nullable =
    type.isUnion() && type.types.some((member) => isNullishFlag(member.flags, ctx.reader.ts));
  const nonNull = nullable ? ctx.reader.checker.getNonNullableType(type) : type;
  assertValidTraversal(type, nonNull, site, ctx.reader, state);
  if ((nonNull.flags & ctx.reader.ts.TypeFlags.Never) !== 0) {
    throw new Error(`Bare null or undefined GraphQL output type is not supported at ${site.path}`);
  }

  const unwrappedNode = readOutputTypeNode(typeNode, nullable ? type : undefined, ctx.reader);
  const inner = await convertNonNullOutputType(
    nonNull,
    unwrappedNode.node,
    unwrappedNode.outerAlias,
    site,
    ctx,
    state,
  );
  return { ...inner, nullable: inner.nullable || nullable };
};

/** @throws {Error} */
export const convertTsOutputType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): Promise<GraphqlTypeRef> =>
  convertTsOutputTypeInternal(type, typeNode, site, ctx, INITIAL_TRAVERSAL);
