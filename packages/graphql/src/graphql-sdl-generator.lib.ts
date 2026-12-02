import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  ClassMetadata,
  MethodInfo,
  TypedPropertyInfo,
  TypeInfo,
} from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import { assertName, specifiedScalarTypes } from 'graphql';
import { match } from 'ts-pattern';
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

type RuntimeUnionFields = Record<string, Record<string, string[]>>;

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

const resolveGqlOutputScalarRef = (
  typeNode: TSTypeNode | undefined,
  sourceFile: import('typescript').SourceFile,
  checker: TSTypeChecker,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const typeName = getTypeReferenceName(typeNode, ts);
  if (typeName === 'GqlOutput') return resolveDirectGqlOutputScalarRef(typeNode, sourceFile, ts);

  const alias = getTypeAliasDeclaration(typeNode, checker, ts);
  return alias
    ? resolveGqlOutputScalarRef(alias.type, alias.getSourceFile(), checker, ts)
    : undefined;
};

const resolveDirectGqlOutputScalarRef = (
  typeNode: TSTypeNode | undefined,
  sourceFile: import('typescript').SourceFile,
  ts: TS,
): GraphqlScalarRef | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  const scalarTypeArg = typeNode.typeArguments?.[0];
  if (!scalarTypeArg || !ts.isTypeQueryNode(scalarTypeArg)) return undefined;
  const scalarName = getEntityNameText(scalarTypeArg.exprName, ts);
  return scalarName ? resolveScalarIdentifier(sourceFile, scalarName, ts) : undefined;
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

const resolveTypeReferenceSymbol = (
  typeNode: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
): import('typescript').Symbol | undefined => {
  const symbol = checker.getSymbolAtLocation(typeNode.typeName);
  if (!symbol) return undefined;
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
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
  // TypeScript rejects circular aliases, so following the chain terminates.
  return alias ? getUnionTypeNode(alias.type, checker, ts) : undefined;
};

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

// TypeScript orders union members by internal type id; the declaration order is what users wrote.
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

const isNullishTypeNode = (typeNode: TSTypeNode, ts: TS): boolean =>
  typeNode.kind === ts.SyntaxKind.UndefinedKeyword ||
  (ts.isLiteralTypeNode(typeNode) && typeNode.literal.kind === ts.SyntaxKind.NullKeyword);

// A non-generic reference names its own declaration, even when that declaration
// is an alias of another generic type (type UserPayload = Result<User, AppError>).
const getDeclaredTypeNodeName = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  if (!typeNode || !ts.isTypeReferenceNode(typeNode)) return undefined;
  if (!ts.isIdentifier(typeNode.typeName) || typeNode.typeArguments) return undefined;
  const symbol = resolveTypeReferenceSymbol(typeNode, checker, ts);
  const declaredFlags = ts.SymbolFlags.TypeAlias | ts.SymbolFlags.Interface | ts.SymbolFlags.Class;
  return symbol && (symbol.flags & declaredFlags) !== 0 ? typeNode.typeName.text : undefined;
};

const getUnionName = (
  typeNode: TSTypeNode | undefined,
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
): string => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ts);
  if (unwrapped && ts.isUnionTypeNode(unwrapped)) {
    const [single, ...rest] = unwrapped.types.filter((node) => !isNullishTypeNode(node, ts));
    if (single && rest.length === 0) {
      return getUnionName(single, checker.getTypeFromTypeNode(single), checker, ts);
    }
  }
  return (
    getDeclaredTypeNodeName(unwrapped, checker, ts) ??
    getOwnTypeName(type, checker, ts) ??
    checker.typeToString(type)
  );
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

type PrimitiveType = Extract<TypeInfo, { kind: 'primitive' }>['type'];

const primitiveTypeFlags = (primitive: PrimitiveType, ts: TS): number =>
  ({
    string: ts.TypeFlags.StringLike,
    number: ts.TypeFlags.NumberLike,
    boolean: ts.TypeFlags.BooleanLike,
    null: ts.TypeFlags.Null,
    undefined: ts.TypeFlags.Undefined,
  })[primitive];

const matchesLiteral = (value: string | number | boolean, type: TSType, checker: TSTypeChecker) =>
  type.isStringLiteral() || type.isNumberLiteral()
    ? type.value === value
    : checker.typeToString(type) === String(value);

const matchesObjectProperties = (
  properties: readonly TypedPropertyInfo[],
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
): boolean => {
  if (checker.getPropertiesOfType(type).length !== properties.length) return false;
  return properties.every((prop) => {
    const symbol = checker.getPropertyOfType(type, prop.name);
    return (
      symbol !== undefined &&
      matchesTypeInfo(prop.type, checker.getTypeOfSymbol(symbol), checker, ts)
    );
  });
};

// Members can share field names and differ only in literal or field types, so a
// candidate is matched by its structure, not by the set of its field names.
const matchesTypeInfo = (info: TypeInfo, type: TSType, checker: TSTypeChecker, ts: TS): boolean => {
  if (info.kind === 'primitive' && (type.getFlags() & primitiveTypeFlags(info.type, ts)) !== 0) {
    return true;
  }
  if (type.isUnion() && info.kind !== 'union') {
    return type.types.some((member) => matchesTypeInfo(info, member, checker, ts));
  }
  return match(info)
    .with({ kind: 'primitive' }, () => false)
    .with({ kind: 'literal' }, (literal) => matchesLiteral(literal.value, type, checker))
    .with({ kind: 'object' }, (object) =>
      matchesObjectProperties(object.properties, type, checker, ts),
    )
    .with(
      { kind: 'array' },
      (array) =>
        checker.isArrayType(type) &&
        matchesTypeInfo(array.items, getTypeArguments(type)[0] ?? type, checker, ts),
    )
    .with({ kind: 'union' }, (union) =>
      union.types.every((member) => matchesTypeInfo(member, type, checker, ts)),
    )
    .with(
      { kind: 'promise' },
      (promise) =>
        isPromiseTsType(type) &&
        matchesTypeInfo(promise.inner, unwrapPromiseType(type, checker), checker, ts),
    )
    .with({ kind: 'named' }, (named) => type.aliasSymbol?.getName() === named.name)
    .with({ kind: 'unknown' }, { kind: 'ref' }, () => true)
    .exhaustive();
};

// Each member claims its own candidate so two members never publish one shape.
const assignUnionMemberBaseTypes = (
  candidates: readonly TypeInfo[],
  memberTypes: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
): readonly TypeInfo[] =>
  memberTypes.reduce<{ readonly claimed: readonly number[]; readonly bases: readonly TypeInfo[] }>(
    (acc, memberType, index) => {
      const matchedIndex = candidates.findIndex(
        (candidate, candidateIndex) =>
          !acc.claimed.includes(candidateIndex) &&
          matchesTypeInfo(candidate, memberType, checker, ts),
      );
      const chosenIndex = matchedIndex === -1 ? index : matchedIndex;
      return {
        claimed: [...acc.claimed, chosenIndex],
        bases: [...acc.bases, candidates[chosenIndex] ?? { kind: 'unknown' }],
      };
    },
    { claimed: [], bases: [] },
  ).bases;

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
const isPromiseTsType = (type: TSType): boolean => type.getSymbol()?.getName() === 'Promise';

const unwrapPromiseType = (type: TSType, _checker: TSTypeChecker): TSType => {
  if (!isPromiseTsType(type)) return type;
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

const toTypeNamePart = (value: string): string =>
  (value.match(/[A-Za-z0-9]+/g) ?? [])
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join('');

const getTypeArgumentName = (type: TSType, checker: TSTypeChecker, ts: TS): string => {
  if (checker.isArrayType(type)) {
    const itemType = getTypeArguments(type)[0];
    return `${itemType ? getTypeArgumentName(itemType, checker, ts) : 'Unknown'}List`;
  }
  return toTypeNamePart(getOwnTypeName(type, checker, ts) ?? checker.typeToString(type));
};

const getDeclaredTypeParameterCount = (symbol: import('typescript').Symbol, ts: TS): number => {
  const declaration = symbol.declarations?.[0];
  if (!declaration) return 0;
  if (!ts.isInterfaceDeclaration(declaration) && !ts.isClassDeclaration(declaration)) return 0;
  return declaration.typeParameters?.length ?? 0;
};

// Each instantiation of a generic type gets its own name (Success<User> -> UserSuccess):
// sharing the bare name would merge differently shaped instantiations into one GraphQL type.
const withTypeArgumentNames = (
  name: string,
  typeArguments: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
): string => `${typeArguments.map((arg) => getTypeArgumentName(arg, checker, ts)).join('')}${name}`;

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
  const awaitedType = unwrapPromiseType(tsType, ctx.checker);
  if (awaitedType !== tsType) {
    // Method metadata already awaits the return type; the TS type and node must follow it.
    return enrichGraphqlTypeInfo(base, awaitedType, getPromiseInnerTypeNode(typeNode, ctx.ts), ctx);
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
  // The property symbol carries the instantiated type; a node inside a generic
  // declaration only says T.
  const propSymbol = ctx.checker.getPropertyOfType(tsType, prop.name);
  const propTsType = propSymbol
    ? ctx.checker.getTypeOfSymbol(propSymbol)
    : propTypeNode
      ? ctx.checker.getTypeFromTypeNode(propTypeNode)
      : tsType;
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

/** @throws {Error} */
const enrichNamedUnionMember = async (
  memberType: TSType,
  memberBase: TypeInfo,
  unionTypeNode: import('typescript').UnionTypeNode | undefined,
  ctx: EnrichTypeContext,
): Promise<{ readonly name: string; readonly type: GraphqlOutputTypeInfo }> => {
  // Only a node that denotes this very member type is kept; it carries GqlOutput scalar markers.
  const memberNode = unionTypeNode?.types.find(
    (node) => ctx.checker.getTypeFromTypeNode(node) === memberType,
  );
  const memberName =
    getDeclaredTypeNodeName(memberNode, ctx.checker, ctx.ts) ??
    getOwnTypeName(memberType, ctx.checker, ctx.ts) ??
    ctx.checker.typeToString(memberType);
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
  if (nonNullishBaseTypes.length < 2) return undefined;
  if (!nonNullishBaseTypes.every((member) => member.kind === 'object')) return undefined;
  if (!tsType.isUnion()) return undefined;
  const memberTypes = sortByDeclaredOrder(
    tsType.types.filter((member) => !isNullishTsType(member, ctx.ts)),
    unionTypeNode,
    ctx.checker,
  );
  if (memberTypes.length !== nonNullishBaseTypes.length) return undefined;
  const unionName = getUnionName(typeNode, tsType, ctx.checker, ctx.ts);
  const memberBases = assignUnionMemberBaseTypes(
    nonNullishBaseTypes,
    memberTypes,
    ctx.checker,
    ctx.ts,
  );
  const members = await Promise.all(
    memberTypes.map((memberType, index) =>
      enrichNamedUnionMember(
        memberType,
        memberBases[index] ?? { kind: 'unknown' },
        unionTypeNode,
        ctx,
      ),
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
    sourceFile: classNode.getSourceFile(),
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
): RuntimeUnionFields => {
  const unions: RuntimeUnionFields = {};
  for (const [typeName, fields] of ctx.unionFields.entries()) {
    unions[typeName] = Object.fromEntries(
      [...fields.entries()].map(([memberName, memberFields]) => [memberName, [...memberFields]]),
    );
  }
  return unions;
};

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
