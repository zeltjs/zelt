import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  ClassMetadata,
  MethodInfo,
  TypedPropertyInfo,
  TypeInfo,
} from '@zeltjs/decorator-metadata/inspect';
import {
  createTypeExtractor,
  getOrCreateProgram,
  getTypeMetadata,
} from '@zeltjs/decorator-metadata/inspect';
import { assertName, specifiedScalarTypes } from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef, resolveGraphqlArgs } from './analyze-gql-args.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import type { GraphqlOperationMetadata, GraphqlResolverClass } from './graphql-metadata.lib';
import { readDirectOperationKind } from './graphql-metadata.lib';
import { analyzeGraphqlModels } from './graphql-model-analysis.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import { readOwnEntry } from './graphql-record.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import type { TypeArgumentScope } from './graphql-type-argument-scope.lib';
import {
  emptyTypeArgumentScope,
  enterGenericDeclaration,
  resolveTypeArgumentNode,
  resolveTypeReferenceSymbol,
} from './graphql-type-argument-scope.lib';
import type { GraphqlSchemaAdapter } from './json-schema-to-graphql-args.lib';
import { renderGraphqlArgs } from './json-schema-to-graphql-args.lib';
import type { GraphqlOutputTypeInfo, GraphqlScalarRef } from './type-to-graphql.lib';
import {
  addEnumFieldMappingForType,
  addGraphqlField,
  convertTypeInfoToGraphqlRef,
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
} from './type-to-graphql.lib';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
type TSMethodDeclaration = import('typescript').MethodDeclaration;
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;
type TSTypeElement = import('typescript').TypeElement;
type TSTypeNode = import('typescript').TypeNode;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeReference = import('typescript').TypeReference;

export type GenerateSdlOptions = {
  readonly tsconfig?: string;
  readonly schemaAdapter?: GraphqlSchemaAdapter;
  readonly schemaResolver?: GqlSchemaResolver;
  readonly scalarResolver?: GqlSchemaResolver;
};

type OperationKind = 'query' | 'mutation' | 'resolveField';

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

type RuntimeBindings = Record<
  string,
  Record<string, { readonly resolver: string; readonly method: string }>
>;

type RuntimeEnumFields = Record<string, Record<string, Readonly<Record<string, string>>>>;

type AnalyzeResolversResult = {
  readonly schemaSdl: string;
  readonly runtime: GeneratedGraphqlRuntime;
};

type MethodTypeNames = {
  readonly returnTypeName: string | undefined;
  readonly parentTypeName: string | undefined;
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
  readonly returnType: GraphqlOutputTypeInfo | undefined;
};

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

// ts.Type does not expose typeArguments structurally; the TypeReference shape
// is only known after the array/reference checks performed by the callers.
function narrowToTypeReference(type: TSType): TSTypeReference;
function narrowToTypeReference(type: TSType): TSType {
  return type;
}

const isQueryData = (method: MethodInfo): boolean =>
  method.props.some((prop) => Reflect.get(prop, 'kind') === 'queryData');

const getOperationMetadata = (method: MethodInfo): GraphqlOperationMetadata | undefined => {
  for (const prop of method.props) {
    const kind = readDirectOperationKind(Reflect.get(prop, 'kind'));
    if (kind) {
      const fieldName: unknown = Reflect.get(prop, 'fieldName');
      return {
        kind,
        ...(typeof fieldName === 'string' ? { fieldName } : {}),
      };
    }
  }
  return undefined;
};

const renderType = (ref: { readonly type: string; readonly nullable: boolean }): string =>
  ref.nullable ? ref.type : `${ref.type}!`;

const findClassDeclaration = (
  sourceFile: import('typescript').SourceFile,
  className: string,
  ts: TS,
): TSClassDeclaration | undefined => {
  let found: TSClassDeclaration | undefined;

  const visit = (node: import('typescript').Node): void => {
    if (found) return;
    if (ts.isClassDeclaration(node) && node.name?.text === className) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
};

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

const toImportSpecifier = (modulePath: string): string => {
  if (modulePath.startsWith('file:')) return modulePath;
  if (isAbsolute(modulePath) || modulePath.startsWith('./') || modulePath.startsWith('../')) {
    return pathToFileURL(modulePath).href;
  }
  return modulePath;
};

/** @throws {Error} */
const defaultScalarResolver: GqlSchemaResolver = async (modulePath) => {
  const imported: unknown = await import(toImportSpecifier(modulePath));
  if (typeof imported !== 'object' || imported === null) {
    throw new Error(`Module '${modulePath}' did not resolve to an object`);
  }
  return { ...imported };
};

const resolveRelativeModuleSpecifier = (
  sourceFile: import('typescript').SourceFile,
  specifier: string,
): string => {
  if (!specifier.startsWith('.')) return specifier;
  const resolved = resolve(dirname(sourceFile.fileName), specifier);
  return resolved.endsWith('.ts') || resolved.endsWith('.js') ? resolved : `${resolved}.ts`;
};

const findExportNameInElements = (
  elements: readonly import('typescript').ImportSpecifier[],
  localName: string,
): string | undefined => {
  for (const elem of elements) {
    if (elem.name.text !== localName) continue;
    return elem.propertyName?.text ?? elem.name.text;
  }
  return undefined;
};

const resolveImportedName = (
  importDecl: import('typescript').ImportDeclaration,
  localName: string,
  ts: TS,
): string | undefined => {
  const namedBindings = importDecl.importClause?.namedBindings;
  if (!namedBindings || !ts.isNamedImports(namedBindings)) return undefined;
  return findExportNameInElements(namedBindings.elements, localName);
};

const findIdentifierImport = (
  sourceFile: import('typescript').SourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt)) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const exportName = resolveImportedName(stmt, localName, ts);
    if (!exportName) continue;
    return {
      modulePath: resolveRelativeModuleSpecifier(sourceFile, stmt.moduleSpecifier.text),
      exportName,
    };
  }
  return undefined;
};

const hasExportedLocalVariable = (
  sourceFile: import('typescript').SourceFile,
  identifierName: string,
  ts: TS,
): boolean => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const isExported = stmt.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword,
    );
    if (!isExported) continue;
    if (
      stmt.declarationList.declarations.some(
        (decl) => ts.isIdentifier(decl.name) && decl.name.text === identifierName,
      )
    ) {
      return true;
    }
  }
  return false;
};

const getEntityNameText = (name: import('typescript').EntityName, ts: TS): string | undefined => {
  if (ts.isIdentifier(name)) return name.text;
  return undefined;
};

const getTypeReferenceName = (typeNode: TSTypeNode | undefined, ts: TS): string | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  return ts.isIdentifier(typeNode.typeName) ? typeNode.typeName.text : undefined;
};

const resolveScalarIdentifier = (
  sourceFile: import('typescript').SourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const imported = findIdentifierImport(sourceFile, localName, ts);
  if (imported) return imported;
  if (hasExportedLocalVariable(sourceFile, localName, ts)) {
    return { modulePath: sourceFile.fileName, exportName: localName };
  }
  return undefined;
};

// The scalar is looked up in the file where GqlOutput is written, which may be
// a type module imported by the resolver rather than the resolver file itself.
const resolveGqlOutputScalarRef = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): GraphqlScalarRef | undefined => {
  if (!typeNode) return undefined;
  if (getTypeReferenceName(typeNode, ts) === 'GqlOutput') {
    return resolveDirectGqlOutputScalarRef(typeNode, ts);
  }
  const alias = getTypeAliasDeclaration(typeNode, checker, ts);
  return alias ? resolveGqlOutputScalarRef(alias.type, checker, ts) : undefined;
};

const resolveDirectGqlOutputScalarRef = (
  typeNode: TSTypeNode,
  ts: TS,
): GraphqlScalarRef | undefined => {
  if (!ts.isTypeReferenceNode(typeNode)) return undefined;
  const scalarTypeArg = typeNode.typeArguments?.[0];
  if (!scalarTypeArg || !ts.isTypeQueryNode(scalarTypeArg)) return undefined;
  const scalarName = getEntityNameText(scalarTypeArg.exprName, ts);
  return scalarName ? resolveScalarIdentifier(typeNode.getSourceFile(), scalarName, ts) : undefined;
};

/** @throws {Error} */
const resolveGraphqlScalarTypeInfo = async (
  ref: GraphqlScalarRef,
  options: GenerateSdlOptions,
): Promise<GraphqlOutputTypeInfo> => {
  const resolver = options.scalarResolver ?? options.schemaResolver ?? defaultScalarResolver;
  const mod = await resolver(ref.modulePath);
  const scalar = parseGqlScalar(mod[ref.exportName]);
  if (!scalar) {
    throw new Error(`Export '${ref.exportName}' is not a gqlScalar: ${ref.modulePath}`);
  }
  return { kind: 'graphqlScalar', name: scalar.name, ref, scalar };
};

const getTypeAliasDeclaration = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): TSTypeAliasDeclaration | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  const symbol = resolveTypeReferenceSymbol(typeNode, checker, ts);
  return toTypeAliasDeclaration(symbol?.declarations?.[0], ts);
};

const toTypeAliasDeclaration = (
  declaration: import('typescript').Declaration | undefined,
  ts: TS,
): TSTypeAliasDeclaration | undefined =>
  declaration && ts.isTypeAliasDeclaration(declaration) ? declaration : undefined;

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

type ScopedTypeNode = {
  readonly typeNode: TSTypeNode | undefined;
  readonly ctx: EnrichTypeContext;
};

const enterScope = (
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
):
  | { readonly declaration: TSTypeAliasDeclaration; readonly ctx: EnrichTypeContext }
  | undefined => {
  const entry = enterGenericDeclaration(typeNode, ctx.typeArguments, ctx.checker, ctx.ts);
  if (!entry || !ctx.ts.isTypeAliasDeclaration(entry.declaration)) return undefined;
  return { declaration: entry.declaration, ctx: { ...ctx, typeArguments: entry.scope } };
};

const getPromiseInnerTypeNode = (
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): ScopedTypeNode => {
  if (typeNode && ctx.ts.isTypeReferenceNode(typeNode)) {
    if (getTypeReferenceName(typeNode, ctx.ts) === 'Promise') {
      return { typeNode: typeNode.typeArguments?.[0], ctx };
    }
  }
  const alias = enterScope(typeNode, ctx);
  return alias
    ? getPromiseInnerTypeNode(alias.declaration.type, alias.ctx)
    : { typeNode: undefined, ctx };
};

const getUnionTypeNode = (
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
):
  | { readonly union: import('typescript').UnionTypeNode; readonly ctx: EnrichTypeContext }
  | undefined => {
  const unwrapped = unwrapReadonlyTypeNode(
    resolveTypeArgumentNode(typeNode, ctx.typeArguments, ctx.checker, ctx.ts),
    ctx.ts,
  );
  if (!unwrapped) return undefined;
  if (ctx.ts.isUnionTypeNode(unwrapped)) return { union: unwrapped, ctx };
  const alias = enterScope(unwrapped, ctx);
  // TypeScript rejects circular aliases, so following the chain terminates.
  return alias ? getUnionTypeNode(alias.declaration.type, alias.ctx) : undefined;
};

// Property declarations of Success<T> name T; entering the declaration binds T.
const getObjectDeclarationScope = (
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): EnrichTypeContext => {
  const entry = enterGenericDeclaration(typeNode, ctx.typeArguments, ctx.checker, ctx.ts);
  if (!entry) return ctx;
  const entered = { ...ctx, typeArguments: entry.scope };
  return ctx.ts.isTypeAliasDeclaration(entry.declaration)
    ? getObjectDeclarationScope(entry.declaration.type, entered)
    : entered;
};

const isNullishTypeNode = (typeNode: TSTypeNode, ts: TS): boolean =>
  typeNode.kind === ts.SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(typeNode) && typeNode.literal.kind === ts.SyntaxKind.NullKeyword);

// A non-generic reference names its own declaration, even when that declaration
// is an alias of a generic type (type UserPayload = Result<User, AppError>).
const getDeclaredTypeNodeName = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ts);
  if (!unwrapped || !ts.isTypeReferenceNode(unwrapped)) return undefined;
  if (!ts.isIdentifier(unwrapped.typeName) || unwrapped.typeArguments) return undefined;
  const symbol = resolveTypeReferenceSymbol(unwrapped, checker, ts);
  const declaredFlags = ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface | ts.SymbolFlags.Class;
  return symbol && (symbol.flags & declaredFlags) !== 0 ? unwrapped.typeName.text : undefined;
};

/** @throws {Error} */
const getTsTypeName = (
  typeNode: TSTypeNode | undefined,
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
): string =>
  getDeclaredTypeNodeName(typeNode, checker, ts) ??
  getOwnTypeName(type, checker, ts) ??
  checker.typeToString(type);

const isDeclaredByTypeNode = (
  node: TSTypeNode,
  memberType: TSType,
  checker: TSTypeChecker,
): boolean => {
  const nodeType = checker.getTypeFromTypeNode(node);
  if (nodeType === memberType) return true;
  if (memberType.aliasSymbol) return nodeType.aliasSymbol === memberType.aliasSymbol;
  const symbol = memberType.getSymbol();
  return symbol !== undefined && nodeType.getSymbol() === symbol;
};

// TypeScript orders union members by internal type id; the SDL follows the order users wrote.
const sortByDeclaredOrder = (
  memberTypes: readonly TSType[],
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  checker: TSTypeChecker,
): readonly TSType[] => {
  if (!unionTypeNode) return memberTypes;
  const declaredIndex = (memberType: TSType): number => {
    const index = unionTypeNode.types.findIndex((node) =>
      isDeclaredByTypeNode(node, memberType, checker),
    );
    return index === -1 ? unionTypeNode.types.length : index;
  };
  return [...memberTypes].sort((left, right) => declaredIndex(left) - declaredIndex(right));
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

/** @throws {Error} */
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

/** @throws {Error} */
const getTypeArgumentName = (type: TSType, checker: TSTypeChecker, ts: TS): string => {
  if (checker.isArrayType(type)) {
    const itemType = getTypeArguments(type)[0];
    return `${itemType ? getTypeArgumentName(itemType, checker, ts) : 'Unknown'}List`;
  }
  const ownName = getOwnTypeName(type, checker, ts);
  if (ownName === undefined && (type.flags & ts.TypeFlags.Object) !== 0) {
    throw new Error(
      `GraphQL cannot name the anonymous type argument ${checker.typeToString(type)}: declare it as a named type`,
    );
  }
  const name = ownName ?? checker.typeToString(type);
  return (name.match(/[A-Za-z0-9]+/g) ?? [])
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join('');
};

const getDeclaredTypeParameterCount = (symbol: import('typescript').Symbol, ts: TS): number => {
  const declaration = symbol.declarations?.[0];
  if (!declaration) return 0;
  if (!ts.isInterfaceDeclaration(declaration) && !ts.isClassDeclaration(declaration)) return 0;
  return declaration.typeParameters?.length ?? 0;
};

// Each instantiation of a generic type gets its own name (Success<User> -> UserSuccess);
// two instantiations sharing the bare name would be two shapes under one GraphQL type.
/** @throws {Error} */
const withTypeArgumentNames = (
  name: string,
  typeArguments: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
): string => `${typeArguments.map((arg) => getTypeArgumentName(arg, checker, ts)).join('')}${name}`;

/** @throws {Error} */
const getOwnTypeName = (type: TSType, checker: TSTypeChecker, ts: TS): string | undefined => {
  const aliasSymbol = type.aliasSymbol;
  if (aliasSymbol) {
    return withTypeArgumentNames(aliasSymbol.getName(), type.aliasTypeArguments ?? [], checker, ts);
  }
  const symbol = type.getSymbol();
  const symbolName = symbol?.getName();
  if (!symbol || !symbolName || symbolName === '__type') return undefined;
  const typeArguments = getTypeArguments(type).slice(0, getDeclaredTypeParameterCount(symbol, ts));
  return withTypeArgumentNames(symbolName, typeArguments, checker, ts);
};

/** @throws {Error} */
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

  return getOwnTypeName(unwrapped, checker, ts);
};

type EnrichTypeContext = {
  readonly typeArguments: TypeArgumentScope;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
  readonly options: GenerateSdlOptions;
};

/** @throws {Error} */
const enrichGraphqlTypeInfo = async (
  base: TypeInfo,
  tsType: TSType,
  writtenTypeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo> => {
  const typeNode = resolveTypeArgumentNode(writtenTypeNode, ctx.typeArguments, ctx.checker, ctx.ts);
  const scalarRef = resolveGqlOutputScalarRef(typeNode, ctx.checker, ctx.ts);
  if (scalarRef) return resolveGraphqlScalarTypeInfo(scalarRef, ctx.options);
  if (base.kind === 'promise') return enrichPromiseTypeInfo(base, tsType, typeNode, ctx);
  const awaitedType = unwrapPromiseType(tsType, ctx.checker);
  if (awaitedType !== tsType) {
    // Method metadata is already awaited; the TS type and node must follow it.
    const inner = getPromiseInnerTypeNode(typeNode, ctx);
    return enrichGraphqlTypeInfo(base, awaitedType, inner.typeNode, inner.ctx);
  }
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
): Promise<GraphqlOutputTypeInfo> => {
  const inner = getPromiseInnerTypeNode(typeNode, ctx);
  return {
    ...base,
    inner: await enrichGraphqlTypeInfo(
      base.inner,
      unwrapPromiseType(tsType, ctx.checker),
      inner.typeNode,
      inner.ctx,
    ),
  };
};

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

const getDeclaredTypeNode = (
  symbol: import('typescript').Symbol | undefined,
  ts: TS,
): TSTypeNode | undefined => {
  const declaration = symbol?.declarations?.[0];
  const isProperty =
    declaration !== undefined &&
    (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration));
  return isProperty ? declaration.type : undefined;
};

/** @throws {Error} */
const enrichObjectProperty = async (
  prop: TypedPropertyInfo,
  tsType: TSType,
  ctx: EnrichTypeContext,
): Promise<Omit<TypedPropertyInfo, 'type'> & { readonly type: GraphqlOutputTypeInfo }> => {
  // The property symbol carries the instantiated type, and its declaration the
  // GqlOutput markers, wherever the object type was written (alias, interface,
  // inline literal, or a generic whose T the scope maps to the written argument).
  const propSymbol = ctx.checker.getPropertyOfType(tsType, prop.name);
  const propTypeNode = getDeclaredTypeNode(propSymbol, ctx.ts);
  const propTsType = propSymbol ? ctx.checker.getTypeOfSymbol(propSymbol) : tsType;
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
  const declarationCtx = getObjectDeclarationScope(typeNode, ctx);
  const properties = await Promise.all(
    base.properties.map((prop) => enrichObjectProperty(prop, tsType, declarationCtx)),
  );
  return { ...base, properties };
};

// An exact node is preferred; a generic member such as Success<T> only matches by
// its declaration, which is unambiguous when no other member shares it.
const findNamedUnionMemberNode = (
  memberType: TSType,
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  checker: TSTypeChecker,
): TSTypeNode | undefined => {
  const nodes = unionTypeNode?.types ?? [];
  const exact = nodes.find((node) => checker.getTypeFromTypeNode(node) === memberType);
  if (exact) return exact;
  const declared = nodes.filter((node) => isDeclaredByTypeNode(node, memberType, checker));
  return declared.length === 1 ? declared[0] : undefined;
};

/** @throws {Error} */
const enrichNamedUnionMember = async (
  memberType: TSType,
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  extractType: (type: TSType) => TypeInfo,
  ctx: EnrichTypeContext,
): Promise<{ readonly name: string; readonly type: GraphqlOutputTypeInfo }> => {
  const memberNode = findNamedUnionMemberNode(memberType, unionTypeNode, ctx.checker);
  return {
    name: getTsTypeName(memberNode, memberType, ctx.checker, ctx.ts),
    type: await enrichGraphqlTypeInfo(extractType(memberType), memberType, memberNode, ctx),
  };
};

/** @throws {Error} */
const tryEnrichNamedUnionTypeInfo = async (
  base: TypeInfo & { kind: 'union' },
  tsType: TSType,
  typeNode: TSTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<GraphqlOutputTypeInfo | undefined> => {
  if (!tsType.isUnion()) return undefined;
  const memberTypes = tsType.types.filter((member) => !isNullishTsType(member, ctx.ts));
  // Members are read from this checker's own types rather than paired with the
  // inspected union, which may come from another Program in another order.
  const { extractType } = createTypeExtractor(ctx.ts, ctx.checker, 'always');
  const isObjectMember = (member: TSType): boolean => extractType(member).kind === 'object';
  if (memberTypes.length < 2 || !memberTypes.every(isObjectMember)) return undefined;
  const scoped = getUnionTypeNode(typeNode, ctx);
  const members = await Promise.all(
    sortByDeclaredOrder(memberTypes, scoped?.union, ctx.checker).map((memberType) =>
      enrichNamedUnionMember(memberType, scoped?.union, extractType, scoped?.ctx ?? ctx),
    ),
  );
  return {
    kind: 'graphqlNamedUnion',
    name: getUnionName(typeNode, tsType, ctx),
    nullable: base.types.some(isNullishTypeInfo),
    members,
  };
};

// `Result | null` is named by its non-null part.
/** @throws {Error} */
const getUnionName = (
  typeNode: TSTypeNode | undefined,
  type: TSType,
  ctx: EnrichTypeContext,
): string => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ctx.ts);
  if (unwrapped && ctx.ts.isUnionTypeNode(unwrapped)) {
    const [single, ...rest] = unwrapped.types.filter((node) => !isNullishTypeNode(node, ctx.ts));
    if (single && rest.length === 0) {
      return getUnionName(single, ctx.checker.getTypeFromTypeNode(single), ctx);
    }
  }
  return getTsTypeName(unwrapped, type, ctx.checker, ctx.ts);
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
      const memberNode = resolveTypeArgumentNode(
        findUnionMemberTypeNode(unionTypeNode.types, memberBase, index, ctx.checker, ctx.ts),
        ctx.typeArguments,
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
  const namedUnion = await tryEnrichNamedUnionTypeInfo(base, tsType, typeNode, ctx);
  if (namedUnion) return namedUnion;
  const scoped = getUnionTypeNode(typeNode, ctx);
  return scoped ? enrichFallbackUnionTypeInfo(base, tsType, scoped.union, scoped.ctx) : base;
};

/** @throws {Error} */
const getMethodTypeNames = async (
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
    typeArguments: emptyTypeArgumentScope,
    checker,
    ts,
    options,
  });

  return { returnTypeName, parentTypeName, argsSchemaRef, returnType };
};

type ResolverClassNode = {
  readonly classNode: TSClassDeclaration;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

type ResolverProgram = {
  readonly program: import('typescript').Program;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

// One generation reads every resolver through one Program: model types are compared by identity,
// and a cache cleared by a concurrent generation must not split them across Programs.
/** @throws {Error | UnsupportedTypeScriptVersionError} */
const loadResolverProgram = async (options: GenerateSdlOptions): Promise<ResolverProgram> => {
  const programResult = await getOrCreateProgram(resolve(options.tsconfig ?? 'tsconfig.json'));
  if (programResult.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${programResult.error.message}`);
  }
  return programResult.value;
};

const findResolverClassNode = (
  resolver: GraphqlResolverClass,
  metadata: ClassMetadata,
  { checker, program, ts }: ResolverProgram,
): ResolverClassNode | undefined => {
  if (!metadata.pos) return undefined;
  const sourceFile = program.getSourceFile(metadata.pos.sourceFile);
  if (!sourceFile) return undefined;

  const classNode = findClassDeclaration(sourceFile, resolver.name, ts);
  return classNode ? { classNode, checker, ts } : undefined;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const getResolverTypeNames = async (
  resolver: GraphqlResolverClass,
  metadata: ClassMetadata,
  program: ResolverProgram,
  options: GenerateSdlOptions,
): Promise<Map<string, MethodTypeNames>> => {
  const found = findResolverClassNode(resolver, metadata, program);
  if (!found) return new Map();

  const result = new Map<string, MethodTypeNames>();
  for (const method of metadata.methods) {
    if (typeof method.name !== 'string') continue;
    result.set(
      method.name,
      await getMethodTypeNames(
        found.classNode,
        method.name,
        found.checker,
        found.ts,
        method.returnType,
        options,
      ),
    );
  }
  return result;
};

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:addRootField
 */
const addRootField = (
  fields: Map<string, string>,
  fieldName: string,
  type: GraphqlOutputTypeInfo,
  typeNameHint: string | undefined,
  argsRendered: string,
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): void => {
  const ref = convertTypeInfoToGraphqlRef(type, ctx, typeNameHint ?? fallbackTypeName(fieldName));
  const rendered = `${argsRendered}: ${renderType(ref)}`;
  const existing = fields.get(fieldName);
  if (existing && existing !== rendered) {
    throw new Error(`Duplicate GraphQL root field with incompatible type: ${fieldName}`);
  }
  fields.set(fieldName, rendered);
};

/** @throws {Error} */
const addRuntimeBinding = (
  bindings: RuntimeBindings,
  typeName: string,
  fieldName: string,
  resolverName: string,
  methodName: string,
): void => {
  const typeBindings = readOwnEntry(bindings, typeName) ?? {};
  const existing = readOwnEntry(typeBindings, fieldName);
  const next = { resolver: resolverName, method: methodName };
  if (existing && (existing.resolver !== next.resolver || existing.method !== next.method)) {
    throw new Error(`Duplicate GraphQL runtime binding: ${typeName}.${fieldName}`);
  }
  bindings[typeName] = { ...typeBindings, [fieldName]: next };
};

const printRoot = (name: 'Query' | 'Mutation', fields: Map<string, string>): string | undefined => {
  if (fields.size === 0) return undefined;
  const lines = [...fields.entries()].map(([fieldName, suffix]) => `  ${fieldName}${suffix}`);
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

const buildSdl = (roots: RootFields, definitions: readonly string[]): string => {
  const parts = [
    printRoot('Query', roots.query),
    printRoot('Mutation', roots.mutation),
    ...definitions,
  ].flatMap((part) => (part === undefined ? [] : [part]));

  return parts.length > 0 ? `${parts.join('\n\n')}\n` : '';
};

const buildRuntimeEnumFields = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): RuntimeEnumFields => {
  const enumFields: RuntimeEnumFields = {};
  for (const [typeName, fields] of ctx.enumFields.entries()) {
    enumFields[typeName] = Object.fromEntries(fields.entries());
  }
  return enumFields;
};

const buildRuntimeScalarRefs = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): NonNullable<GeneratedGraphqlRuntime['scalarRefs']> => {
  const scalarRefs: NonNullable<GeneratedGraphqlRuntime['scalarRefs']> = {};
  for (const [typeName, definition] of ctx.scalars.entries()) {
    scalarRefs[typeName] = definition.ref;
  }
  return scalarRefs;
};

const buildRuntimeScalars = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): NonNullable<GeneratedGraphqlRuntime['scalars']> => {
  const scalars: NonNullable<GeneratedGraphqlRuntime['scalars']> = {};
  for (const [typeName, definition] of ctx.scalars.entries()) {
    scalars[typeName] = definition.scalar;
  }
  return scalars;
};

const buildRuntimeUnions = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): NonNullable<GeneratedGraphqlRuntime['unions']> =>
  Object.fromEntries([...ctx.unions].map(([typeName, union]) => [typeName, union.resolution]));

type AnalysisState = {
  readonly typeCtx: ReturnType<typeof createGraphqlTypeContext>;
  readonly roots: RootFields;
  readonly bindings: RuntimeBindings;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:addRuntimeBinding
 */
const registerRootMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  kind: 'query' | 'mutation',
  names: MethodTypeNames | undefined,
  argsRendered: string,
): void => {
  const fields = kind === 'query' ? state.roots.query : state.roots.mutation;
  const rootTypeName = kind === 'query' ? 'Query' : 'Mutation';
  addRootField(fields, fieldName, returnType, names?.returnTypeName, argsRendered, state.typeCtx);
  addEnumFieldMappingForType(state.typeCtx, rootTypeName, fieldName, returnType);
  addRuntimeBinding(state.bindings, rootTypeName, fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerFieldMethod
 */
const registerFieldMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  names: MethodTypeNames | undefined,
): void => {
  if (!names?.parentTypeName) {
    throw new Error(`@ResolveField() ${resolverName}.${methodName} requires named parent type`);
  }
  addGraphqlField(state.typeCtx, names.parentTypeName, fieldName, returnType, names.returnTypeName);
  addRuntimeBinding(state.bindings, names.parentTypeName, fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerResolverMethod
 */
const registerResolverMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  kind: OperationKind,
  names: MethodTypeNames | undefined,
  argsRendered: string,
): void => {
  if (kind === 'resolveField') {
    if (argsRendered !== '') {
      throw new Error(
        `args() on @ResolveField() is not supported yet: ${resolverName}.${methodName}`,
      );
    }
    registerFieldMethod(state, resolverName, methodName, fieldName, returnType, names);
    return;
  }
  registerRootMethod(
    state,
    resolverName,
    methodName,
    fieldName,
    returnType,
    kind,
    names,
    argsRendered,
  );
};

/** @throws {Error} */
const renderMethodArgs = async (
  names: MethodTypeNames | undefined,
  resolverName: string,
  methodName: string,
  options: GenerateSdlOptions,
): Promise<string> => {
  const ref = names?.argsSchemaRef;
  if (!ref) return '';
  if (!options.schemaAdapter) {
    throw new Error(`args() requires the schemaAdapter option: ${resolverName}.${methodName}`);
  }
  const args = await resolveGraphqlArgs(ref, options.schemaAdapter, options.schemaResolver);
  return renderGraphqlArgs(args);
};

const buildInspectOptions = (
  options: GenerateSdlOptions,
): Parameters<typeof getTypeMetadata>[1] => ({
  ...(options.tsconfig ? { tsconfig: options.tsconfig } : {}),
  expandStrategy: 'always',
});

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getDirectOperationMetadata
 */
const getDirectOperationMetadata = (method: MethodInfo, resolverName: string) => {
  const hasModelOperation = method.props.some((prop) => {
    const kind: unknown = Reflect.get(prop, 'kind');
    return kind === 'relation' || kind === 'resolveMultiField';
  });
  if (hasModelOperation) {
    throw new Error(`Unexpected model operation: ${resolverName}.${String(method.name)}`);
  }
  const operation = getOperationMetadata(method);
  if (!operation) return undefined;
  if (
    operation.kind !== 'query' &&
    operation.kind !== 'mutation' &&
    operation.kind !== 'resolveField'
  ) {
    throw new Error(`Unexpected model operation: ${resolverName}.${String(method.name)}`);
  }
  return { ...operation, kind: operation.kind };
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerResolverMethod
 */
const registerAnalyzedMethod = async (
  method: MethodInfo,
  resolverName: string,
  state: AnalysisState,
  methodTypeNames: ReadonlyMap<string, MethodTypeNames>,
  options: GenerateSdlOptions,
): Promise<void> => {
  if (typeof method.name !== 'string') return;
  const operation = getDirectOperationMetadata(method, resolverName);
  if (!operation) return;
  const names = methodTypeNames.get(method.name);
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  registerResolverMethod(
    state,
    resolverName,
    method.name,
    operation.fieldName ?? method.name,
    names?.returnType ?? method.returnType,
    operation.kind,
    names,
    argsRendered,
  );
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolver = async (
  resolver: GraphqlResolverClass,
  state: AnalysisState,
  program: ResolverProgram,
  options: GenerateSdlOptions,
  dataOnly: boolean,
): Promise<void> => {
  const metadataResult = await getTypeMetadata(
    toInspectableClass(resolver),
    buildInspectOptions(options),
  );
  if (metadataResult.isErr()) {
    const err = metadataResult.error;
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${err.message}`);
  }

  const metadata = metadataResult.value;
  const methodTypeNames = await getResolverTypeNames(resolver, metadata, program, options);

  for (const method of metadata.methods) {
    if (dataOnly && !isQueryData(method)) continue;
    await registerAnalyzedMethod(method, resolver.name, state, methodTypeNames, options);
  }
};

type ModelRenderContext = {
  readonly inputs: readonly import('./graphql-model-analysis.lib').ModelResolverInput[];
  readonly analysis: ReturnType<typeof analyzeGraphqlModels>;
  readonly resolvers: readonly GraphqlResolverClass[];
  readonly program: ResolverProgram;
  readonly options: GenerateSdlOptions;
  readonly state: AnalysisState;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:assertModelNameAvailable
 */
const assertModelNameAvailable = (name: string, state: AnalysisState): void => {
  const { objects, enums, scalars, unions } = state.typeCtx;
  assertName(name);
  const reserved = [
    'Query',
    'Mutation',
    'Subscription',
    ...specifiedScalarTypes.map((type) => type.name),
  ];
  if (
    reserved.includes(name) ||
    objects.has(name) ||
    enums.has(name) ||
    scalars.has(name) ||
    unions.has(name)
  ) {
    throw new Error(`Duplicate GraphQL type: ${name}`);
  }
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getModelMethodNames
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const getModelMethodNames = async (
  context: ModelRenderContext,
  resolverName: string,
): Promise<ReadonlyMap<string, MethodTypeNames>> => {
  const input = context.inputs.find((item) => item.resolver === resolverName);
  const resolver = context.resolvers.find((item) => item.name === resolverName);
  if (!input || !resolver) throw new Error(`Missing resolver ${resolverName}`);
  return getResolverTypeNames(resolver, input.metadata, context.program, context.options);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:renderModelFields
 */
const renderModelFields = (context: ModelRenderContext, name: string): string[] => {
  const { analysis, state } = context;
  const lines: string[] = [];
  for (const [fieldName, field] of Object.entries(analysis.fields[name] ?? {})) {
    const binding = analysis.bindings[name]?.[fieldName];
    if (!binding) throw new Error(`Missing binding ${name}.${fieldName}`);
    if (field.kind === 'computed') {
      lines.push(`  ${fieldName}: ${renderGraphqlModelValue(field.value)}`);
    } else if (field.kind === 'relation') {
      lines.push(`  ${fieldName}: ${renderGraphqlModelResult(field.target, field.shape)}`);
    }
    addRuntimeBinding(state.bindings, name, fieldName, binding.resolver, binding.method);
  }
  return lines;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:renderModelFields
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const renderModelDefinition = async (
  context: ModelRenderContext,
  name: string,
  model: import('./graphql-model.types').GraphqlModelDefinition,
): Promise<string> => {
  assertModelNameAvailable(name, context.state);
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
  lines.push(...renderModelFields(context, name));
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 */
const registerModelQuery = async (
  context: ModelRenderContext,
  resolverName: string,
  methodName: string,
  fieldName: string,
  names: MethodTypeNames | undefined,
): Promise<void> => {
  const { analysis, options, state } = context;
  const field = analysis.fields['Query']?.[fieldName];
  if (field?.kind !== 'query') throw new Error(`Missing model query ${resolverName}.${methodName}`);
  if (state.roots.query.has(fieldName))
    throw new Error(`Duplicate GraphQL root field: ${fieldName}`);
  const args = await renderMethodArgs(names, resolverName, methodName, options);
  state.roots.query.set(
    fieldName,
    `${args}: ${renderGraphqlModelResult(field.target, field.shape)}`,
  );
  addRuntimeBinding(state.bindings, 'Query', fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const registerModelQueries = async (context: ModelRenderContext): Promise<void> => {
  for (const input of context.inputs.filter((item) =>
    context.analysis.modelResolvers.has(item.resolver),
  )) {
    const methodNames = await getModelMethodNames(context, input.resolver);
    for (const method of input.metadata.methods.filter((method) => !isQueryData(method))) {
      const operation = getOperationMetadata(method);
      if (typeof method.name !== 'string' || operation?.kind !== 'query') continue;
      await registerModelQuery(
        context,
        input.resolver,
        method.name,
        operation.fieldName ?? method.name,
        methodNames.get(method.name),
      );
    }
  }
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const renderModels = async (context: ModelRenderContext): Promise<string[]> => {
  const definitions: string[] = [];
  for (const [name, model] of Object.entries(context.analysis.models)) {
    definitions.push(await renderModelDefinition(context, name, model));
  }
  for (const name of Object.keys(context.analysis.models)) {
    assertModelNameAvailable(name, context.state);
  }
  await registerModelQueries(context);
  return definitions;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const inspectModelResolver = async (
  resolver: GraphqlResolverClass,
  program: ResolverProgram,
  options: GenerateSdlOptions,
) => {
  const result = await getTypeMetadata(toInspectableClass(resolver), buildInspectOptions(options));
  if (result.isErr()) {
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${result.error.message}`);
  }
  const found = findResolverClassNode(resolver, result.value, program);
  if (!found) throw new Error(`Cannot inspect GraphQL resolver ${resolver.name}`);
  return { resolver: resolver.name, metadata: result.value, ...found };
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<AnalyzeResolversResult> => {
  const program = await loadResolverProgram(options);
  const inputs = await Promise.all(
    resolvers.map((resolver) => inspectModelResolver(resolver, program, options)),
  );
  const analysis = analyzeGraphqlModels(inputs);
  const state: AnalysisState = {
    typeCtx: createGraphqlTypeContext(new Set(Object.keys(analysis.models))),
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
  for (const resolver of resolvers) {
    await analyzeResolver(
      resolver,
      state,
      program,
      options,
      analysis.modelResolvers.has(resolver.name),
    );
  }
  const modelDefinitions = await renderModels({
    inputs,
    analysis,
    resolvers,
    program,
    options,
    state,
  });
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...modelDefinitions,
  ]);
  return {
    schemaSdl,
    runtime: {
      schemaSdl,
      bindings: state.bindings,
      ...(Object.keys(analysis.models).length
        ? { models: analysis.models, modelFields: analysis.fields }
        : {}),
      enumFields: buildRuntimeEnumFields(state.typeCtx),
      scalarRefs: buildRuntimeScalarRefs(state.typeCtx),
      scalars: buildRuntimeScalars(state.typeCtx),
      unions: buildRuntimeUnions(state.typeCtx),
    },
  };
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSdlForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<string> => {
  const result = await analyzeResolvers(resolvers, options);
  return result.schemaSdl;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const result = await analyzeResolvers(resolvers, options);
  return result.runtime;
};
