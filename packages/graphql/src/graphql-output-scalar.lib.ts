import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GqlSchemaResolver } from './analyze-gql-args.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import { ok, rejected } from './graphql-model-read.lib';
import type { GraphqlScalarRef } from './type-to-graphql.lib';

type TS = typeof import('typescript');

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
  if (importDecl.importClause?.name?.text === localName) return 'default';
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

const matchesNamespace = (
  statement: import('typescript').ImportDeclaration,
  name: string,
  ts: TS,
): boolean => {
  const binding = statement.importClause?.namedBindings;
  return !!binding && ts.isNamespaceImport(binding) && binding.name.text === name;
};

const findNamespaceScalar = (
  sourceFile: import('typescript').SourceFile,
  name: import('typescript').QualifiedName,
  ts: TS,
): GraphqlScalarRef | undefined => {
  const namespace = name.left;
  if (!ts.isIdentifier(namespace)) return undefined;
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue;
    if (!matchesNamespace(statement, namespace.text, ts)) continue;
    return {
      modulePath: resolveRelativeModuleSpecifier(sourceFile, statement.moduleSpecifier.text),
      exportName: name.right.text,
    };
  }
  return undefined;
};

export const readScalarRef = (
  arg: import('typescript').TypeNode | undefined,
  ts: TS,
): GraphqlScalarRef | undefined => {
  if (!arg || !ts.isTypeQueryNode(arg)) return undefined;
  const sourceFile = arg.getSourceFile();
  const name = arg.exprName;
  if (ts.isIdentifier(name)) {
    return (
      findIdentifierImport(sourceFile, name.text, ts) ??
      (hasExportedLocalVariable(sourceFile, name.text, ts)
        ? { modulePath: sourceFile.fileName, exportName: name.text }
        : undefined)
    );
  }
  return findNamespaceScalar(sourceFile, name, ts);
};

/** @throws {Error} */
export const loadGraphqlScalar = async (
  ref: GraphqlScalarRef,
  options: { scalarResolver?: GqlSchemaResolver; schemaResolver?: GqlSchemaResolver },
) => {
  const resolver = options.scalarResolver ?? options.schemaResolver ?? defaultScalarResolver;
  const mod = await resolver(ref.modulePath);
  const scalar = parseGqlScalar(mod[ref.exportName]);
  if (!scalar) {
    return rejected(`Export '${ref.exportName}' is not a gqlScalar: ${ref.modulePath}`);
  }
  return ok({ kind: 'graphqlScalar' as const, name: scalar.name, ref, scalar });
};
