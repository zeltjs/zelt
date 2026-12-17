import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseGqlScalar } from '../../../authoring/scalar/main';
import type { GqlSchemaResolver } from '../arguments/main';
import type { GenerateSdlOptions } from '../options.types';
import type { GraphqlOutputTypeInfo, GraphqlScalarRef } from '../output/codegen';

type TS = typeof import('typescript');
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeChecker = import('typescript').TypeChecker;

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

export const getTypeReferenceName = (
  typeNode: TSTypeNode | undefined,
  ts: TS,
): string | undefined => {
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

export const resolveGqlOutputScalarRef = (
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
export const resolveGraphqlScalarTypeInfo = async (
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

export const getTypeAliasDeclaration = (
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
