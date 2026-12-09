import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GqlSchemaResolver } from './analyze-gql-args.lib';
import type { AnyGqlScalar } from './gql-scalar.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import type { GraphqlScalarRef } from './graphql-type-registry.lib';

type TS = typeof import('typescript');
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeNode = import('typescript').TypeNode;
type TSSourceFile = import('typescript').SourceFile;
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;

export type LegacyScalarOptions = {
  readonly scalarResolver?: GqlSchemaResolver;
  readonly schemaResolver?: GqlSchemaResolver;
};

export type LoadedLegacyScalar = {
  readonly name: string;
  readonly ref: GraphqlScalarRef;
  readonly scalar: AnyGqlScalar;
};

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

const resolveRelativeModuleSpecifier = (sourceFile: TSSourceFile, specifier: string): string => {
  if (!specifier.startsWith('.')) return specifier;
  const resolved = resolve(dirname(sourceFile.fileName), specifier);
  return resolved.endsWith('.ts') || resolved.endsWith('.js') ? resolved : `${resolved}.ts`;
};

const findImportedExportName = (
  importDecl: import('typescript').ImportDeclaration,
  localName: string,
  ts: TS,
): string | undefined => {
  const bindings = importDecl.importClause?.namedBindings;
  if (!bindings || !ts.isNamedImports(bindings)) return undefined;
  const elem = bindings.elements.find((e) => e.name.text === localName);
  return elem ? (elem.propertyName?.text ?? elem.name.text) : undefined;
};

const findIdentifierImport = (
  sourceFile: TSSourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const exportName = findImportedExportName(stmt, localName, ts);
    if (exportName) {
      return {
        modulePath: resolveRelativeModuleSpecifier(sourceFile, stmt.moduleSpecifier.text),
        exportName,
      };
    }
  }
  return undefined;
};

const hasExportedLocalVariable = (
  sourceFile: TSSourceFile,
  identifierName: string,
  ts: TS,
): boolean => {
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    const exported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    const found = stmt.declarationList.declarations.some(
      (decl) => ts.isIdentifier(decl.name) && decl.name.text === identifierName,
    );
    if (found) return true;
  }
  return false;
};

const resolveScalarIdentifier = (
  sourceFile: TSSourceFile,
  localName: string,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const imported = findIdentifierImport(sourceFile, localName, ts);
  if (imported) return imported;
  return hasExportedLocalVariable(sourceFile, localName, ts)
    ? { modulePath: sourceFile.fileName, exportName: localName }
    : undefined;
};

const resolveDirectGqlOutputRef = (
  typeNode: import('typescript').TypeReferenceNode,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const arg = typeNode.typeArguments?.[0];
  if (!arg || !ts.isTypeQueryNode(arg) || !ts.isIdentifier(arg.exprName)) return undefined;
  return resolveScalarIdentifier(typeNode.getSourceFile(), arg.exprName.text, ts);
};

const resolveAliasedDeclaration = (
  typeNode: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
): TSTypeAliasDeclaration | undefined => {
  const raw = checker.getSymbolAtLocation(typeNode.typeName);
  if (!raw) return undefined;
  const symbol = (raw.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(raw) : raw;
  const decl = symbol.declarations?.[0];
  return decl && ts.isTypeAliasDeclaration(decl) ? decl : undefined;
};

const resolveLegacyScalarFromRefNode = (
  typeNode: import('typescript').TypeReferenceNode,
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): GraphqlScalarRef | undefined => {
  if (ts.isIdentifier(typeNode.typeName) && typeNode.typeName.text === 'GqlOutput') {
    return resolveDirectGqlOutputRef(typeNode, ts);
  }
  const alias = resolveAliasedDeclaration(typeNode, checker, ts);
  if (!alias || seen.has(alias)) return undefined;
  return resolveLegacyScalarRefFromNode(alias.type, checker, ts, new Set([...seen, alias]));
};

export const resolveLegacyScalarRefFromNode = (
  typeNode: TSTypeNode | undefined,
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSTypeAliasDeclaration> = new Set(),
): GraphqlScalarRef | undefined => {
  if (!typeNode) return undefined;
  if (ts.isParenthesizedTypeNode(typeNode)) {
    return resolveLegacyScalarRefFromNode(typeNode.type, checker, ts, seen);
  }
  if (!ts.isTypeReferenceNode(typeNode)) return undefined;
  return resolveLegacyScalarFromRefNode(typeNode, checker, ts, seen);
};

const createLegacyScalarLoader = (options: LegacyScalarOptions) => {
  const cache = new Map<string, Promise<LoadedLegacyScalar>>();
  const resolver = options.scalarResolver ?? options.schemaResolver ?? defaultScalarResolver;

  /** @throws {Error} */
  return async (ref: GraphqlScalarRef): Promise<LoadedLegacyScalar> => {
    const key = `${ref.modulePath}#${ref.exportName}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const pending = (async () => {
      const mod = await resolver(ref.modulePath);
      const scalar = parseGqlScalar(mod[ref.exportName]);
      if (!scalar) {
        throw new Error(`Export '${ref.exportName}' is not a gqlScalar: ${ref.modulePath}`);
      }
      return { name: scalar.name, ref, scalar };
    })();
    cache.set(key, pending);
    return pending;
  };
};

export const createLegacyScalarReader = (
  { checker, ts }: { readonly checker: TSTypeChecker; readonly ts: TS },
  options: LegacyScalarOptions,
) => {
  const load = createLegacyScalarLoader(options);
  const argumentNames = new WeakMap<TSTypeNode, string>();

  /** @throws {Error} */
  const loadScalar = async (node: TSTypeNode | undefined) => {
    const ref = resolveLegacyScalarRefFromNode(node, checker, ts);
    return ref ? load(ref) : undefined;
  };

  /** @throws {Error} */
  const loadArgumentNames = async (node: TSTypeNode | undefined): Promise<void> => {
    if (!node || !ts.isTypeReferenceNode(node)) return;
    for (const argument of node.typeArguments ?? []) {
      const scalar = await loadScalar(argument);
      if (scalar) {
        argumentNames.set(argument, scalar.name);
      } else {
        await loadArgumentNames(argument);
      }
    }
  };

  return {
    loadScalar,
    loadArgumentNames,
    readArgumentName: (node: TSTypeNode | undefined) => node && argumentNames.get(node),
  };
};
