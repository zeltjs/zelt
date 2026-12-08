import type { AnyGqlScalar } from './gql-scalar.lib';
import { isValidGraphqlFieldName, toGraphqlTypeName, toPascalCase } from './graphql-name.lib';
import {
  isGraphqlScalarMarkerProperty,
  readGraphqlScalarMarker,
} from './graphql-scalar-marker.lib';
import type { TsOutputReader, UnnamedMemberDescriptor } from './graphql-ts-name.lib';
import {
  genericBaseSymbolName,
  isDefaultLibDeclaration,
  isDefaultLibSymbol,
  nameUnnamedUnionMember,
  readDeclaredGraphqlName,
} from './graphql-ts-name.lib';
import type {
  GraphqlTypeRef,
  GraphqlTypeRegistry,
  UnionMemberRegistration,
} from './graphql-type-registry.lib';
import {
  addFieldToObject,
  buildEnumValues,
  claimGraphqlEnum,
  claimGraphqlObject,
  claimGraphqlScalar,
  claimGraphqlUnion,
  recordGraphqlEnumField,
  renderGraphqlTypeRef,
  warnGraphqlWidening,
} from './graphql-type-registry.lib';
import {
  analyzeObjectUnionMember,
  assertUnionMembersDistinguishable,
  classifyUnionMember,
} from './graphql-union-check.lib';

type TSType = import('typescript').Type;
type TSUnionType = import('typescript').UnionType;
type TSTypeNode = import('typescript').TypeNode;
type TSSymbol = import('typescript').Symbol;
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;

export type OutputSite = {
  readonly nameHint: string;
  readonly path: string;
  readonly isProperty?: boolean;
};

export type TsOutputContext = {
  readonly reader: TsOutputReader;
  readonly registry: GraphqlTypeRegistry;
  readonly registeredScalars: ReadonlyMap<string, AnyGqlScalar>;
  readonly scalarValueTypes: Map<string, TSType[]>;
};

type TraversalState = {
  readonly depth: number;
  readonly inlineStack: ReadonlySet<TSType>;
};

const INITIAL_TRAVERSAL: TraversalState = { depth: 0, inlineStack: new Set() };
const MAX_GENERIC_EXPANSION_DEPTH = 64;

const isInternalPropertyName = (name: string): boolean =>
  name.startsWith('__@') || isGraphqlScalarMarkerProperty(name);

const isNullishFlag = (flags: number, ts: TsOutputReader['ts']): boolean =>
  (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;

const isDefaultLibNamedRef = (
  node: import('typescript').TypeReferenceNode,
  names: ReadonlySet<string>,
  reader: TsOutputReader,
): boolean => {
  const sym = reader.checker.getSymbolAtLocation(node.typeName);
  return sym !== undefined && names.has(sym.getName()) && isDefaultLibSymbol(sym, reader.program);
};

const PROMISE_NAMES = new Set(['Promise']);
const ARRAY_NAMES = new Set(['Array', 'ReadonlyArray']);

export const unwrapPromiseTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  if (!typeNode) return undefined;
  if (reader.ts.isParenthesizedTypeNode(typeNode)) {
    return unwrapPromiseTypeNode(typeNode.type, reader);
  }
  if (!reader.ts.isTypeReferenceNode(typeNode)) return typeNode;
  return isDefaultLibNamedRef(typeNode, PROMISE_NAMES, reader)
    ? typeNode.typeArguments?.[0]
    : typeNode;
};

const unwrapTransparentTypeNode = (
  typeNode: TSTypeNode,
  ts: TsOutputReader['ts'],
): TSTypeNode | undefined =>
  ts.isParenthesizedTypeNode(typeNode) || ts.isTypeOperatorNode(typeNode)
    ? typeNode.type
    : undefined;

const unwrapArrayTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  if (!typeNode) return undefined;
  const unwrapped = unwrapTransparentTypeNode(typeNode, reader.ts);
  if (unwrapped) return unwrapArrayTypeNode(unwrapped, reader);
  if (reader.ts.isArrayTypeNode(typeNode)) return typeNode.elementType;
  if (!reader.ts.isTypeReferenceNode(typeNode)) return undefined;
  return isDefaultLibNamedRef(typeNode, ARRAY_NAMES, reader)
    ? typeNode.typeArguments?.[0]
    : undefined;
};

const resolveAliasedSymbol = (symbol: TSSymbol, reader: TsOutputReader): TSSymbol =>
  (symbol.flags & reader.ts.SymbolFlags.Alias) !== 0
    ? reader.checker.getAliasedSymbol(symbol)
    : symbol;

const getNonGenericUserAliasDecl = (
  typeNode: import('typescript').TypeReferenceNode,
  reader: TsOutputReader,
): TSTypeAliasDeclaration | undefined => {
  const raw = reader.checker.getSymbolAtLocation(typeNode.typeName);
  if (!raw) return undefined;
  const decl = resolveAliasedSymbol(raw, reader).declarations?.[0];
  if (!decl || !reader.ts.isTypeAliasDeclaration(decl)) return undefined;
  return decl.typeParameters || isDefaultLibDeclaration(decl, reader.program) ? undefined : decl;
};

const resolveNullableAliasDecl = (
  typeNode: import('typescript').TypeReferenceNode,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): TSTypeAliasDeclaration | undefined => {
  const decl = getNonGenericUserAliasDecl(typeNode, reader);
  if (!decl || seen.has(decl)) return undefined;
  const declType = reader.checker.getTypeFromTypeNode(typeNode);
  const hasNullish =
    declType.isUnion() && declType.types.some((m) => isNullishFlag(m.flags, reader.ts));
  return hasNullish ? decl : undefined;
};

const unwrapNonNullUnionNode = (
  typeNode: import('typescript').UnionTypeNode,
  reader: TsOutputReader,
): TSTypeNode => {
  const kept = typeNode.types.filter(
    (branch) => !isNullishFlag(reader.checker.getTypeFromTypeNode(branch).flags, reader.ts),
  );
  return kept.length === 1 && kept[0] ? kept[0] : typeNode;
};

const unwrapNullableRefNode = (
  typeNode: import('typescript').TypeReferenceNode,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): { readonly node: TSTypeNode | undefined; readonly outerAliasName?: string } => {
  const decl = resolveNullableAliasDecl(typeNode, reader, seen);
  if (!decl) return { node: typeNode };
  const inner = unwrapNonNullTypeNode(decl.type, reader, new Set([...seen, decl]));
  return { node: inner.node, outerAliasName: inner.outerAliasName ?? decl.name.text };
};

const unwrapNonNullTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration> = new Set(),
): { readonly node: TSTypeNode | undefined; readonly outerAliasName?: string } => {
  if (!typeNode) return { node: undefined };
  if (reader.ts.isParenthesizedTypeNode(typeNode)) {
    return unwrapNonNullTypeNode(typeNode.type, reader, seen);
  }
  if (reader.ts.isUnionTypeNode(typeNode)) {
    return { node: unwrapNonNullUnionNode(typeNode, reader) };
  }
  return reader.ts.isTypeReferenceNode(typeNode)
    ? unwrapNullableRefNode(typeNode, reader, seen)
    : { node: typeNode };
};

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

const isPureStringBrand = (type: TSType, reader: TsOutputReader): boolean =>
  type.isIntersection() && type.types.some((t) => (t.flags & reader.ts.TypeFlags.String) !== 0);

const isPureNumberBrand = (type: TSType, reader: TsOutputReader): boolean =>
  type.isIntersection() && type.types.some((t) => (t.flags & reader.ts.TypeFlags.Number) !== 0);

const isFullBooleanType = (type: TSType, reader: TsOutputReader): boolean => {
  const { TypeFlags } = reader.ts;
  if ((type.flags & TypeFlags.Boolean) !== 0) return true;
  if (type.isIntersection() && type.types.some((t) => (t.flags & TypeFlags.Boolean) !== 0)) {
    return true;
  }
  if (!type.isUnion()) return false;
  const allBool = type.types.every((m) => (m.flags & TypeFlags.BooleanLike) !== 0);
  if (!allBool) return false;
  const spellings = new Set(type.types.map((m) => reader.checker.typeToString(m)));
  return spellings.has('true') && spellings.has('false');
};

const collectStringLiterals = (type: TSType): readonly string[] | undefined => {
  if (type.isStringLiteral()) return [type.value];
  if (!type.isUnion()) return undefined;
  const values: string[] = [];
  for (const member of type.types) {
    if (!member.isStringLiteral()) return undefined;
    values.push(member.value);
  }
  return values.length > 0 ? values : undefined;
};

const isAllStringLike = (type: TSType, ts: TsOutputReader['ts']): boolean => {
  const members = type.isUnion() ? type.types : [type];
  return members.length > 0 && members.every((m) => (m.flags & ts.TypeFlags.StringLike) !== 0);
};

const isAllNumberLike = (type: TSType, ts: TsOutputReader['ts']): boolean => {
  const members = type.isUnion() ? type.types : [type];
  return members.length > 0 && members.every((m) => (m.flags & ts.TypeFlags.NumberLike) !== 0);
};

const resolveEnumNameHint = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  reader: TsOutputReader,
): string => {
  if (site.isProperty) {
    const sym = type.getSymbol();
    if (
      sym &&
      (sym.flags & (reader.ts.SymbolFlags.RegularEnum | reader.ts.SymbolFlags.ConstEnum)) !== 0
    ) {
      return sym.getName();
    }
    return site.nameHint;
  }
  const declared = readDeclaredGraphqlName(type, typeNode, reader);
  return declared?.name ?? outerAliasName ?? site.nameHint;
};

const tryConvertBooleanScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  if (isFullBooleanType(type, reader)) return { type: 'Boolean', nullable: false };
  if ((type.flags & reader.ts.TypeFlags.BooleanLiteral) !== 0 && !type.isUnion()) {
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript boolean literal '${label}' at ${site.path} is widened to GraphQL Boolean in SDL`,
    );
    return { type: 'Boolean', nullable: false };
  }
  return undefined;
};

/** @throws {Error} */
const tryConvertStringOrEnum = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  const literals = collectStringLiterals(type);
  if (literals) {
    const built = buildEnumValues(literals);
    if (built.kind === 'ok') {
      const enumName = resolveEnumNameHint(type, typeNode, outerAliasName, site, reader);
      return claimGraphqlEnum(registry, enumName, built.values, built.mapping);
    }
    warnGraphqlWidening(
      registry,
      `TypeScript string literal type at ${site.path} cannot form a distinct GraphQL enum (${built.reason}); widened to GraphQL String`,
    );
    return { type: 'String', nullable: false };
  }
  if ((type.flags & reader.ts.TypeFlags.String) !== 0 || isPureStringBrand(type, reader)) {
    return { type: 'String', nullable: false };
  }
  if (isAllStringLike(type, reader.ts)) {
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript string subtype '${label}' at ${site.path} is widened to GraphQL String in SDL`,
    );
    return { type: 'String', nullable: false };
  }
  return undefined;
};

const tryConvertNumberScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const { reader, registry } = ctx;
  if ((type.flags & reader.ts.TypeFlags.Number) !== 0 || isPureNumberBrand(type, reader)) {
    return { type: 'Float', nullable: false };
  }
  if (isAllNumberLike(type, reader.ts)) {
    const label = reader.checker.typeToString(type);
    warnGraphqlWidening(
      registry,
      `TypeScript numeric literal type '${label}' at ${site.path} is widened to GraphQL Float in SDL`,
    );
    return { type: 'Float', nullable: false };
  }
  return undefined;
};

/** @throws {Error} */
const tryConvertScalarOrEnum = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined =>
  tryConvertBooleanScalar(type, site, ctx) ??
  tryConvertStringOrEnum(type, typeNode, outerAliasName, site, ctx) ??
  tryConvertNumberScalar(type, site, ctx);

/** @throws {Error} */
const convertTupleType = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  const { reader, registry } = ctx;
  const elemType = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
  if (!elemType || (elemType.flags & reader.ts.TypeFlags.Never) !== 0) {
    throw new Error(
      `Empty tuple type '${reader.checker.typeToString(type)}' at ${site.path} cannot be represented in GraphQL SDL`,
    );
  }
  const inner = convertTsOutputTypeInternal(elemType, undefined, site, ctx, {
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
const convertArrayType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  const elemType = ctx.reader.checker.getIndexTypeOfType(type, ctx.reader.ts.IndexKind.Number);
  if (!elemType) {
    throw new Error(`Cannot read array element type at ${site.path}`);
  }
  const elemNode = unwrapArrayTypeNode(typeNode, ctx.reader);
  const inner = convertTsOutputTypeInternal(elemType, elemNode, site, ctx, {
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
  readGraphqlScalarMarker(type, reader) !== undefined ||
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
    if (reader.readModelName?.(member) !== undefined) continue;
    const kind = classifyUnionMember(member, path, reader.checker, reader.ts);
    if (kind !== 'object') {
      throw new Error(
        `GraphQL union '${reader.checker.typeToString(type)}' at ${path} mixes incompatible or non-object members and cannot be represented in SDL`,
      );
    }
  }
};

/** @throws {Error} */
const registerUnionMembers = (
  type: TSUnionType,
  unionName: string,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): readonly UnionMemberRegistration[] => {
  const { reader } = ctx;
  const members = type.types;
  const memberDeclared = members.map((m) => readUnionMemberDeclaredName(m, reader));
  const analyzed = members.map((m, idx) =>
    analyzeObjectUnionMember(
      m,
      memberDeclared[idx]?.label ?? reader.checker.typeToString(m),
      reader.checker,
      reader.ts,
    ),
  );
  assertUnionMembersDistinguishable(unionName, analyzed, reader.checker, reader.ts);
  const descriptors: UnnamedMemberDescriptor[] = members.map((m, idx) => ({
    baseName: genericBaseSymbolName(m, reader),
    fields: analyzed[idx]?.fields ?? [],
    literals: analyzed[idx]?.literals ?? {},
  }));
  const registrations: UnionMemberRegistration[] = [];
  for (let i = 0; i < members.length; i++) {
    const memberType = members[i];
    const analysis = analyzed[i];
    const descriptor = descriptors[i];
    if (!memberType || !analysis || !descriptor) continue;
    const hint =
      memberDeclared[i]?.name ?? nameUnnamedUnionMember(unionName, descriptor, descriptors);
    const memberRef = convertTsOutputTypeInternal(
      memberType,
      undefined,
      { nameHint: hint, path: `${site.path}|${hint}` },
      ctx,
      { depth: state.depth + 1, inlineStack: new Set([...state.inlineStack, type]) },
    );
    registrations.push({
      name: memberRef.type,
      fields: analysis.fields,
      literals: analysis.literals,
    });
  }
  return registrations;
};

/** @throws {Error} */
const convertObjectUnionType = (
  type: TSUnionType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  assertAllObjectUnionMembers(type, site.path, ctx.reader);
  const declared = readDeclaredGraphqlName(type, typeNode, ctx.reader);
  const unionName = toGraphqlTypeName(declared?.name ?? outerAliasName ?? site.nameHint);
  const registrations = registerUnionMembers(type, unionName, site, ctx, state);
  return claimGraphqlUnion(
    ctx.registry,
    unionName,
    declared?.identity,
    declared?.label ?? site.path,
    registrations,
  );
};

const readDeclaredPropertyTypeNode = (
  prop: TSSymbol,
  ts: TsOutputReader['ts'],
): TSTypeNode | undefined => {
  const decl = prop.valueDeclaration ?? prop.declarations?.[0];
  if (!decl) return undefined;
  return ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl) ? decl.type : undefined;
};

export const matchingPropertyTypeNode = (
  prop: TSSymbol,
  propType: TSType,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  const node = readDeclaredPropertyTypeNode(prop, reader.ts);
  if (!node) return undefined;
  return reader.checker.getTypeFromTypeNode(node) === propType ? node : undefined;
};

/** @throws {Error} */
const validatePlainObjectShape = (type: TSType, path: string, reader: TsOutputReader): void => {
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) {
    throw new Error(`Function or constructor type at ${path} cannot be represented in GraphQL SDL`);
  }
  if (reader.checker.getAwaitedType(type) !== type) {
    throw new Error(
      `Nested Promise type at ${path} cannot be represented as a GraphQL object field`,
    );
  }
  if (reader.checker.getIndexInfosOfType(type).length > 0) {
    throw new Error(
      `Dictionary / index-signature type '${reader.checker.typeToString(type)}' at ${path} cannot be represented as a GraphQL object type`,
    );
  }
};

const isNonPublicClassProperty = (
  prop: TSSymbol,
  name: string,
  ts: TsOutputReader['ts'],
): boolean => {
  if (name.startsWith('#') || name.startsWith('__#')) return true;
  const nonPublicMask = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return (prop.declarations ?? []).some(
    (decl) => (ts.getCombinedModifierFlags(decl) & nonPublicMask) !== 0,
  );
};

/** @throws {Error} */
const validateObjectProperty = (
  prop: TSSymbol,
  objectLabel: string,
  path: string,
  reader: TsOutputReader,
): void => {
  const name = prop.getName();
  if (isNonPublicClassProperty(prop, name, reader.ts)) {
    throw new Error(
      `Object type '${objectLabel}' at ${path} has non-public property '${name}', which cannot be represented in GraphQL SDL`,
    );
  }
  const propType = reader.checker.getTypeOfSymbol(prop);
  const nonNullProp = reader.checker.getNonNullableType(propType);
  if (
    (prop.flags & reader.ts.SymbolFlags.Method) !== 0 ||
    nonNullProp.getCallSignatures().length > 0
  ) {
    throw new Error(
      `Object type '${objectLabel}' at ${path} has method or function property '${name}', which cannot be represented in GraphQL SDL`,
    );
  }
  if (!isValidGraphqlFieldName(name)) {
    throw new Error(`Invalid GraphQL field name: ${objectLabel}.${name}`);
  }
};

/** @throws {Error} */
const collectValidObjectProperties = (
  type: TSType,
  objectLabel: string,
  path: string,
  reader: TsOutputReader,
): readonly TSSymbol[] => {
  const props = reader.checker
    .getPropertiesOfType(type)
    .filter((prop) => !isInternalPropertyName(prop.getName()));

  for (const prop of props) {
    validateObjectProperty(prop, objectLabel, path, reader);
  }

  if (props.length === 0) {
    throw new Error(
      `Empty object type '${objectLabel}' at ${path} has no GraphQL fields and cannot be represented in SDL`,
    );
  }
  return props;
};

/** @throws {Error} */
const populateObjectFields = (
  claimed: import('./graphql-type-registry.lib').ClaimedObject,
  props: readonly TSSymbol[],
  site: OutputSite,
  ctx: TsOutputContext,
  nextState: TraversalState,
): void => {
  const { reader, registry } = ctx;
  for (const prop of props) {
    const propName = prop.getName();
    const propType = reader.checker.getTypeOfSymbol(prop);
    const propNode = matchingPropertyTypeNode(prop, propType, reader);
    const optional = (prop.flags & reader.ts.SymbolFlags.Optional) !== 0;
    const propRef = convertTsOutputTypeInternal(
      propType,
      propNode,
      {
        nameHint: `${claimed.name}${toPascalCase(propName)}`,
        path: `${site.path}.${propName}`,
        isProperty: true,
      },
      ctx,
      nextState,
    );
    const rendered = renderGraphqlTypeRef({ ...propRef, nullable: propRef.nullable || optional });
    addFieldToObject(claimed.fields, claimed.name, propName, rendered);
    recordGraphqlEnumField(registry, claimed.name, propName, propRef.enumMapping);
  }
};

const resolveObjectIdentity = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  reader: TsOutputReader,
) => {
  const declared = readDeclaredGraphqlName(type, typeNode, reader);
  return {
    isDeclared: declared !== undefined,
    rawName: declared?.name ?? outerAliasName ?? site.nameHint,
    identity: declared?.identity,
    label: declared?.label ?? site.path,
  };
};

/** @throws {Error} */
const convertObjectType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  const { reader, registry } = ctx;
  validatePlainObjectShape(type, site.path, reader);

  const target = resolveObjectIdentity(type, typeNode, outerAliasName, site, reader);
  const props = collectValidObjectProperties(
    type,
    toGraphqlTypeName(target.rawName),
    site.path,
    reader,
  );
  const claimed = claimGraphqlObject(registry, target.rawName, target.identity, target.label);

  if (!claimed.alreadyDefined) {
    const inlineStack = target.isDeclared
      ? new Set<TSType>()
      : new Set([...state.inlineStack, type]);
    populateObjectFields(claimed, props, site, ctx, { depth: state.depth + 1, inlineStack });
  }

  return { type: claimed.name, nullable: false };
};

/** @throws {Error} */
const assertRegisteredScalar = (name: string, path: string, ctx: TsOutputContext): string => {
  const graphqlName = toGraphqlTypeName(name);
  const registered = ctx.registeredScalars.get(graphqlName);
  if (!registered) {
    throw new Error(
      `GraphQL scalar ${graphqlName} at ${path} is not registered. Register it on the endpoint: graphql({ scalars: [...] }).`,
    );
  }
  if (registered.name !== name) {
    throw new Error(
      `GraphQL scalar ${name} at ${path} is not registered: the endpoint registers ${registered.name} (which also normalizes to ${graphqlName}). Register ${name} instead, or mark the value with ${registered.name}.`,
    );
  }
  return graphqlName;
};

/** @throws {Error} */
const recordScalarValueType = (
  graphqlName: string,
  value: TSType,
  path: string,
  ctx: TsOutputContext,
): void => {
  const previous = ctx.scalarValueTypes.get(graphqlName) ?? [];
  const { checker } = ctx.reader;
  const conflict = previous.find(
    (existing) =>
      !(checker.isTypeAssignableTo(existing, value) && checker.isTypeAssignableTo(value, existing)),
  );
  if (conflict) {
    throw new Error(
      `GraphQL scalar name conflict for ${graphqlName} at ${path}: value type '${checker.typeToString(value)}' is incompatible with '${checker.typeToString(conflict)}'.`,
    );
  }
  if (!previous.includes(value)) {
    ctx.scalarValueTypes.set(graphqlName, [...previous, value]);
  }
};

/** @throws {Error} */
const convertMarkedScalar = (
  type: TSType,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const marker = readGraphqlScalarMarker(type, ctx.reader);
  if (!marker) return undefined;
  if (marker.kind === 'broken') {
    throw new Error(`${marker.problem} (at ${site.path})`);
  }
  if (marker.kind === 'id') return { type: 'ID', nullable: false };
  const graphqlName = assertRegisteredScalar(marker.name, site.path, ctx);
  recordScalarValueType(graphqlName, marker.value, site.path, ctx);
  return claimGraphqlScalar(ctx.registry, graphqlName);
};

/** @throws {Error} */
const convertLeafOutputType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
): GraphqlTypeRef | undefined => {
  const modelName = ctx.reader.readModelName?.(type);
  if (modelName) return { type: modelName, nullable: false };
  return (
    convertMarkedScalar(type, site, ctx) ??
    tryConvertScalarOrEnum(type, typeNode, outerAliasName, site, ctx)
  );
};

/** @throws {Error} */
const convertCompositeOutputType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  const { reader } = ctx;
  if (reader.checker.isTupleType(type)) return convertTupleType(type, site, ctx, state);
  if (reader.checker.isArrayType(type)) return convertArrayType(type, typeNode, site, ctx, state);
  if (type.isUnion()) {
    return convertObjectUnionType(type, typeNode, outerAliasName, site, ctx, state);
  }
  if (isObjectCandidate(type, reader)) {
    return convertObjectType(type, typeNode, outerAliasName, site, ctx, state);
  }
  throw new Error(
    `Unsupported GraphQL output type '${reader.checker.typeToString(type)}' at ${site.path}`,
  );
};

/** @throws {Error} */
const convertNonNullOutputType = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  outerAliasName: string | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  rejectUnsupportedFlags(type, site.path, ctx.reader);
  const leaf = convertLeafOutputType(type, typeNode, outerAliasName, site, ctx);
  if (leaf) return leaf;
  return convertCompositeOutputType(type, typeNode, outerAliasName, site, ctx, state);
};

/** @throws {Error} */
const assertValidTraversal = (
  type: TSType,
  site: OutputSite,
  reader: TsOutputReader,
  state: TraversalState,
): void => {
  if (state.depth > MAX_GENERIC_EXPANSION_DEPTH) {
    throw new Error(
      `GraphQL output type '${reader.checker.typeToString(type)}' at ${site.path} expands without bound`,
    );
  }
  if (state.inlineStack.has(type)) {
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
const convertTsOutputTypeInternal = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  site: OutputSite,
  ctx: TsOutputContext,
  state: TraversalState,
): GraphqlTypeRef => {
  assertValidTraversal(type, site, ctx.reader, state);

  const nullable =
    type.isUnion() && type.types.some((member) => isNullishFlag(member.flags, ctx.reader.ts));
  const nonNull = nullable ? ctx.reader.checker.getNonNullableType(type) : type;
  if ((nonNull.flags & ctx.reader.ts.TypeFlags.Never) !== 0) {
    throw new Error(`Bare null or undefined GraphQL output type is not supported at ${site.path}`);
  }

  const unwrappedNode = unwrapNonNullTypeNode(typeNode, ctx.reader);
  const inner = convertNonNullOutputType(
    nonNull,
    unwrappedNode.node,
    unwrappedNode.outerAliasName,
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
): GraphqlTypeRef => convertTsOutputTypeInternal(type, typeNode, site, ctx, INITIAL_TRAVERSAL);
