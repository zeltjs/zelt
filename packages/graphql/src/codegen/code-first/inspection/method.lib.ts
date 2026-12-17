import type { TypedPropertyInfo, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import { extractGraphqlArgsRef } from '../arguments/main';
import type { GenerateSdlOptions } from '../options.types';
import type { GraphqlOutputTypeInfo } from '../output/codegen';

import type { MethodTypeNames } from './method.types';
import {
  getTypeAliasDeclaration,
  getTypeReferenceName,
  resolveGqlOutputScalarRef,
  resolveGraphqlScalarTypeInfo,
} from './scalar.lib';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
type TSMethodDeclaration = import('typescript').MethodDeclaration;
type TSTypeElement = import('typescript').TypeElement;
type TSTypeNode = import('typescript').TypeNode;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeReference = import('typescript').TypeReference;

// ts.Type does not expose typeArguments structurally; the TypeReference shape
// is only known after the array/reference checks performed by the callers.
function narrowToTypeReference(type: TSType): TSTypeReference;
function narrowToTypeReference(type: TSType): TSType {
  return type;
}

const findMethodDeclaration = (
  classNode: TSClassDeclaration,
  methodName: string,
  ts: TS,
): TSMethodDeclaration | undefined => {
  for (const member of classNode.members) {
    if (!ts.isMethodDeclaration(member)) continue;
    const name = ts.isStringLiteral(member.name) ? member.name.text : member.name.getText();
    if (name === methodName) return member;
  }
  return undefined;
};

const isNullishTsType = (type: TSType, ts: TS): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

const isNullishTypeInfo = (type: TypeInfo): boolean =>
  type.kind === 'primitive' && (type.type === 'null' || type.type === 'undefined');

const getTypeArguments = (type: TSType): readonly TSType[] =>
  narrowToTypeReference(type).typeArguments ?? [];

const getPropertyTypeNodeMap = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): Map<string, TSTypeNode> => {
  const result = new Map<string, TSTypeNode>();
  const collect = (members: readonly TSTypeElement[]): void => {
    for (const member of members) {
      if (!ts.isPropertySignature(member)) continue;
      if (!member.type) continue;
      if (!ts.isIdentifier(member.name)) continue;
      result.set(member.name.text, member.type);
    }
  };

  if (!typeNode) return result;
  if (ts.isTypeLiteralNode(typeNode)) {
    collect(typeNode.members);
    return result;
  }

  const alias = getTypeAliasDeclaration(typeNode, checker, ts);
  if (alias && ts.isTypeLiteralNode(alias.type)) {
    collect(alias.type.members);
  }
  return result;
};

const unwrapReadonlyTypeNode = (
  typeNode: TSTypeNode | undefined,
  ts: TS,
): TSTypeNode | undefined =>
  typeNode && ts.isTypeOperatorNode(typeNode) ? typeNode.type : typeNode;

const getArrayElementTypeNode = (
  typeNode: TSTypeNode | undefined,
  ts: TS,
): TSTypeNode | undefined => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ts);
  if (!unwrapped) return undefined;
  if (ts.isArrayTypeNode(unwrapped)) return unwrapped.elementType;
  if (!ts.isTypeReferenceNode(unwrapped)) return undefined;
  const name = getTypeReferenceName(unwrapped, ts);
  return name === 'ReadonlyArray' || name === 'Array' ? unwrapped.typeArguments?.[0] : undefined;
};

const getPromiseInnerTypeNode = (
  typeNode: TSTypeNode | undefined,
  ts: TS,
): TSTypeNode | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  if (!ts.isIdentifier(typeNode.typeName) || typeNode.typeName.text !== 'Promise') return undefined;
  return typeNode.typeArguments?.[0];
};

const getUnionTypeNode = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): import('typescript').UnionTypeNode | undefined => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ts);
  if (!unwrapped) return undefined;
  if (ts.isUnionTypeNode(unwrapped)) return unwrapped;
  const alias = getTypeAliasDeclaration(unwrapped, checker, ts);
  return alias && ts.isUnionTypeNode(alias.type) ? alias.type : undefined;
};

const isNullishTypeNode = (typeNode: TSTypeNode, ts: TS): boolean =>
  typeNode.kind === ts.SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(typeNode) && typeNode.literal.kind === ts.SyntaxKind.NullKeyword);

const getTypeNodeName = (
  typeNode: TSTypeNode | undefined,
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  if (typeNode && ts.isTypeReferenceNode(typeNode) && ts.isIdentifier(typeNode.typeName)) {
    return typeNode.typeName.text;
  }
  return getOwnTypeName(type) ?? checker.typeToString(type);
};

const hasSameObjectProperties = (
  typeInfo: TypeInfo,
  propertyTypeNodes: ReadonlyMap<string, TSTypeNode>,
): boolean => {
  if (typeInfo.kind !== 'object') return false;
  const typeInfoNames = new Set(typeInfo.properties.map((prop) => prop.name));
  if (typeInfoNames.size !== propertyTypeNodes.size) return false;
  return [...propertyTypeNodes.keys()].every((name) => typeInfoNames.has(name));
};

const findUnionMemberBaseType = (
  candidates: readonly TypeInfo[],
  memberNode: TSTypeNode | undefined,
  fallbackIndex: number,
  checker: TSTypeChecker,
  ts: TS,
): TypeInfo => {
  const propertyTypeNodes = getPropertyTypeNodeMap(memberNode, checker, ts);
  const matched = candidates.find((candidate) =>
    hasSameObjectProperties(candidate, propertyTypeNodes),
  );
  return matched ?? candidates[fallbackIndex] ?? { kind: 'unknown' };
};

const findUnionMemberTypeNode = (
  nodes: readonly TSTypeNode[],
  memberBase: TypeInfo,
  fallbackIndex: number,
  checker: TSTypeChecker,
  ts: TS,
): TSTypeNode | undefined => {
  if (isNullishTypeInfo(memberBase)) {
    return nodes.find((node) => isNullishTypeNode(node, ts)) ?? nodes[fallbackIndex];
  }
  if (memberBase.kind === 'object') {
    return (
      nodes.find((node) =>
        hasSameObjectProperties(memberBase, getPropertyTypeNodeMap(node, checker, ts)),
      ) ?? nodes[fallbackIndex]
    );
  }
  return nodes[fallbackIndex];
};

// Checks the target symbol instead of the rendered type text so aliased
// promises (type AliasedPromise = Promise<T>) unwrap too.
const unwrapPromiseType = (type: TSType, _checker: TSTypeChecker): TSType => {
  if (type.getSymbol()?.getName() !== 'Promise') return type;
  return getTypeArguments(type)[0] ?? type;
};

const getNamedTypeFromUnion = (
  members: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  for (const member of members) {
    if (isNullishTsType(member, ts)) continue;
    const name = getNamedTypeFromTsType(member, checker, ts);
    if (name) return name;
  }
  return undefined;
};

const getOwnTypeName = (type: TSType): string | undefined => {
  const aliasName = type.aliasSymbol?.getName();
  if (aliasName) return aliasName;

  const symbolName = type.getSymbol()?.getName();
  return symbolName && symbolName !== '__type' ? symbolName : undefined;
};

const getNamedTypeFromTsType = (
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  const unwrapped = unwrapPromiseType(type, checker);

  if (unwrapped.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(unwrapped.types, checker, ts);
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(unwrapped)) {
    const itemType = getTypeArguments(unwrapped)[0];
    return itemType ? getNamedTypeFromTsType(itemType, checker, ts) : undefined;
  }

  return getOwnTypeName(unwrapped);
};

type EnrichTypeContext = {
  readonly sourceFile: import('typescript').SourceFile;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
  readonly options: GenerateSdlOptions;
};

/** @throws {Error} */
const enrichGraphqlTypeInfo = async (
  base: TypeInfo,
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => {
  const scalarRef = resolveGqlOutputScalarRef(typeNode, ctx.sourceFile, ctx.checker, ctx.ts);
  if (scalarRef) return resolveGraphqlScalarTypeInfo(scalarRef, ctx.options);
  if (base.kind === 'promise') return enrichPromiseTypeInfo(base, tsType, typeNode, ctx);
  if (base.kind === 'array') return enrichArrayTypeInfo(base, tsType, typeNode, ctx);
  if (base.kind === 'object') return enrichObjectTypeInfo(base, tsType, typeNode, ctx);
  if (base.kind === 'union') return enrichUnionTypeInfo(base, tsType, typeNode, ctx);
  return base;
};

/** @throws {Error} */
const enrichPromiseTypeInfo = async (
  base: TypeInfo & { kind: 'promise' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => ({
  ...base,
  inner: await enrichGraphqlTypeInfo(
    base.inner,
    unwrapPromiseType(tsType, ctx.checker),
    getPromiseInnerTypeNode(typeNode, ctx.ts),
    ctx,
  ),
});

/** @throws {Error} */
const enrichArrayTypeInfo = async (
  base: TypeInfo & { kind: 'array' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => ({
  ...base,
  items: await enrichGraphqlTypeInfo(
    base.items,
    getTypeArguments(tsType)[0] ?? tsType,
    getArrayElementTypeNode(typeNode, ctx.ts),
    ctx,
  ),
});

/** @throws {Error} */
const enrichObjectProperty = async (
  prop: TypedPropertyInfo,
  propertyTypeNodes: ReadonlyMap<string, TSTypeNode>,
  tsType: TSType,
  ctx: EnrichTypeContext,
): Promise<Omit<TypedPropertyInfo, 'type'> & { readonly type: GraphqlOutputTypeInfo }> => {
  const propTypeNode = propertyTypeNodes.get(prop.name);
  const propTsType = propTypeNode ? ctx.checker.getTypeFromTypeNode(propTypeNode) : tsType;
  return {
    ...prop,
    type: await enrichGraphqlTypeInfo(prop.type, propTsType, propTypeNode, ctx),
  };
};

/** @throws {Error} */
const enrichObjectTypeInfo = async (
  base: TypeInfo & { kind: 'object' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => {
  const propertyTypeNodes = getPropertyTypeNodeMap(typeNode, ctx.checker, ctx.ts);
  const properties = await Promise.all(
    base.properties.map((prop) => enrichObjectProperty(prop, propertyTypeNodes, tsType, ctx)),
  );
  return { ...base, properties };
};

const isNamedObjectUnion = (
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  nonNullishBaseTypes: readonly TypeInfo[],
  nonNullishTypeNodes: readonly TSTypeNode[] | undefined,
): boolean =>
  unionTypeNode !== undefined &&
  nonNullishBaseTypes.length > 1 &&
  nonNullishTypeNodes !== undefined &&
  nonNullishBaseTypes.every((member) => member.kind === 'object');

/** @throws {Error} */
const enrichNamedUnionMember = async (
  unionName: string,
  memberNode: TSTypeNode,
  index: number,
  nonNullishBaseTypes: readonly TypeInfo[],
  ctx: EnrichTypeContext,
): Promise<{ readonly name: string; readonly type: GraphqlOutputTypeInfo }> => {
  const memberType = ctx.checker.getTypeFromTypeNode(memberNode);
  const memberName = getTypeNodeName(memberNode, memberType, ctx.checker, ctx.ts);
  if (!memberName) {
    throw new Error(`GraphQL named union ${unionName} member requires a type name`);
  }
  const memberBase = findUnionMemberBaseType(
    nonNullishBaseTypes,
    memberNode,
    index,
    ctx.checker,
    ctx.ts,
  );
  return {
    name: memberName,
    type: await enrichGraphqlTypeInfo(memberBase, memberType, memberNode, ctx),
  };
};

/** @throws {Error} */
const tryEnrichNamedUnionTypeInfo = async (
  base: TypeInfo & { kind: 'union' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo | undefined> => {
  const nullable = base.types.some(isNullishTypeInfo);
  const nonNullishBaseTypes = base.types.filter((t) => !isNullishTypeInfo(t));
  const nonNullishTypeNodes = unionTypeNode?.types.filter(
    (node) => !isNullishTypeNode(node, ctx.ts),
  );
  if (!isNamedObjectUnion(unionTypeNode, nonNullishBaseTypes, nonNullishTypeNodes)) {
    return undefined;
  }
  const unionName = getTypeNodeName(typeNode, tsType, ctx.checker, ctx.ts);
  if (!unionName || !nonNullishTypeNodes) return undefined;
  const members = await Promise.all(
    nonNullishTypeNodes.map((memberNode, index) =>
      enrichNamedUnionMember(unionName, memberNode, index, nonNullishBaseTypes, ctx),
    ),
  );
  return { kind: 'graphqlNamedUnion', name: unionName, nullable, members };
};

/** @throws {Error} */
const enrichFallbackUnionTypeInfo = async (
  base: TypeInfo & { kind: 'union' },
  tsType: TSType,
  unionTypeNode: import('typescript').UnionTypeNode,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => {
  const enrichedTypes = await Promise.all(
    base.types.map((memberBase, index) => {
      const memberNode = findUnionMemberTypeNode(
        unionTypeNode.types,
        memberBase,
        index,
        ctx.checker,
        ctx.ts,
      );
      const memberType = memberNode ? ctx.checker.getTypeFromTypeNode(memberNode) : tsType;
      return enrichGraphqlTypeInfo(memberBase, memberType, memberNode, ctx);
    }),
  );
  return { ...base, types: enrichedTypes };
};

/** @throws {Error} */
const enrichUnionTypeInfo = async (
  base: TypeInfo & { kind: 'union' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => {
  const unionTypeNode = getUnionTypeNode(typeNode, ctx.checker, ctx.ts);
  const namedUnion = await tryEnrichNamedUnionTypeInfo(base, tsType, typeNode, unionTypeNode, ctx);
  if (namedUnion) return namedUnion;
  return unionTypeNode ? enrichFallbackUnionTypeInfo(base, tsType, unionTypeNode, ctx) : base;
};

/** @throws {Error} */
export const getMethodTypeNames = async (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
  ts: TS,
  baseReturnType: TypeInfo,
  options: GenerateSdlOptions,
): Promise<MethodTypeNames> => {
  const methodNode = findMethodDeclaration(classNode, methodName, ts);
  const signature = methodNode ? checker.getSignatureFromDeclaration(methodNode) : undefined;
  if (!methodNode || !signature) {
    return {
      returnTypeName: undefined,
      parentTypeName: undefined,
      argsSchemaRef: undefined,
      returnType: undefined,
    };
  }

  const tsReturnType = signature.getReturnType();
  const returnTypeName = getNamedTypeFromTsType(tsReturnType, checker, ts);
  const firstParam = signature.getParameters()[0];
  const parentTypeName = firstParam
    ? getNamedTypeFromTsType(checker.getTypeOfSymbol(firstParam), checker, ts)
    : undefined;
  const argsSchemaRef = extractGraphqlArgsRef(methodNode, classNode.getSourceFile(), ts);
  const returnType = await enrichGraphqlTypeInfo(baseReturnType, tsReturnType, methodNode.type, {
    sourceFile: classNode.getSourceFile(),
    checker,
    ts,
    options,
  });

  return { returnTypeName, parentTypeName, argsSchemaRef, returnType };
};
