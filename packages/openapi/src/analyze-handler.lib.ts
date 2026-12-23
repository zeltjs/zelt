import { dirname, resolve } from 'node:path';

import type { Position } from '@zeltjs/decorator-metadata/inspect';

type TypeScriptModule = typeof import('typescript');
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;
type TSCallExpression = import('typescript').CallExpression;
type TSImportDeclaration = import('typescript').ImportDeclaration;

export type ValidationTarget = 'json' | 'form';

export type RequestSchemaRef =
  | {
      kind: 'valibot-named';
      readonly modulePath: string;
      readonly exportName: string;
      readonly target: ValidationTarget;
    }
  | { kind: 'unresolved'; readonly reason: 'target' | 'schema' }
  | { kind: 'none' };

const findParameterAtPosition = (
  sourceFile: TSSourceFile,
  offset: number,
  ts: TypeScriptModule,
): TSParameterDeclaration | undefined => {
  const visit = (node: import('typescript').Node): TSParameterDeclaration | undefined => {
    if (node.getStart() === offset && ts.isParameter(node)) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sourceFile);
};

const resolveRelativeModuleSpecifier = (sourceFile: TSSourceFile, specifier: string): string => {
  if (!specifier.startsWith('.')) return specifier;
  const baseDir = dirname(sourceFile.fileName);
  const resolved = resolve(baseDir, specifier);
  return resolved.endsWith('.ts') || resolved.endsWith('.js') ? resolved : `${resolved}.ts`;
};

// `import { Foo as Bar } from './x'; validated(Bar)` must dynamic-import `Foo`
// from `./x`, not `Bar`. propertyName holds the original exported name when an
// alias is present; otherwise name itself is both local and exported.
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
  importDecl: TSImportDeclaration,
  localName: string,
  ts: TypeScriptModule,
): string | undefined => {
  const namedBindings = importDecl.importClause?.namedBindings;
  if (!namedBindings || !ts.isNamedImports(namedBindings)) return undefined;
  return findExportNameInElements(namedBindings.elements, localName);
};

type ResolvedImport = { readonly modulePath: string; readonly exportName: string };

const findIdentifierImport = (
  sourceFile: TSSourceFile,
  localName: string,
  ts: TypeScriptModule,
): ResolvedImport | undefined => {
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

const localExportName = (
  identifier: import('typescript').Identifier,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): string | undefined => {
  const moduleSymbol = checker.getSymbolAtLocation(identifier.getSourceFile());
  const local = checker.getSymbolAtLocation(identifier);
  if (!moduleSymbol || !local) return undefined;
  const symbol = checker.getExportSymbolOfSymbol(local);
  return checker.getExportsOfModule(moduleSymbol).find((candidate) => {
    if (candidate.name === 'default') return false;
    if (candidate === symbol) return true;
    return candidate.declarations?.some(
      (decl) =>
        ts.isExportSpecifier(decl) &&
        !ts.isTypeOnlyExportDeclaration(decl) &&
        checker.getExportSpecifierLocalTargetSymbol(decl) === symbol,
    );
  })?.name;
};

const buildRequestRef = (
  call: TSCallExpression,
  target: ValidationTarget,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  const sourceFile = call.getSourceFile();
  const arg = call.arguments[0] && unwrap(call.arguments[0], ts);
  if (!arg || !ts.isIdentifier(arg)) return { kind: 'unresolved', reason: 'schema' };
  const localName = arg.text;

  const imported = findIdentifierImport(sourceFile, localName, ts);
  if (imported) {
    return {
      kind: 'valibot-named',
      modulePath: imported.modulePath,
      exportName: imported.exportName,
      target,
    };
  }
  const exportName = localExportName(arg, checker, ts);
  if (exportName !== undefined) {
    return {
      kind: 'valibot-named',
      modulePath: sourceFile.fileName,
      exportName,
      target,
    };
  }
  return { kind: 'unresolved', reason: 'schema' };
};

const unwrap = (
  expr: import('typescript').Expression,
  ts: TypeScriptModule,
): import('typescript').Expression => {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr)
  ) {
    return unwrap(expr.expression, ts);
  }
  return expr;
};

const requestBrand = (type: import('typescript').Type, ts: TypeScriptModule) =>
  type
    .getProperties()
    .find((property) =>
      property.declarations?.some(
        (decl) =>
          ts.isPropertySignature(decl) &&
          ts.isComputedPropertyName(decl.name) &&
          ts.isIdentifier(decl.name.expression) &&
          decl.name.expression.text === '__zeltRequestBodyBrand',
      ),
    );

// A wrapper can return a branded accessor while taking unrelated arguments.
const directRequestCall = (
  init: import('typescript').Expression,
  brand: import('typescript').Symbol,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): TSCallExpression | undefined => {
  if (!ts.isCallExpression(init)) return undefined;
  const signature = checker.getResolvedSignature(init)?.declaration;
  return signature && signature.getSourceFile() === brand.declarations?.[0]?.getSourceFile()
    ? init
    : undefined;
};

const analyzeInitializer = (
  init: import('typescript').Expression,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  const brand = requestBrand(checker.getTypeAtLocation(init), ts);
  if (!brand) return { kind: 'none' };
  const target = checker.getTypeOfSymbol(brand);
  if (!target.isStringLiteral() || (target.value !== 'form' && target.value !== 'json')) {
    return { kind: 'unresolved', reason: 'target' };
  }

  const call = directRequestCall(init, brand, checker, ts);
  if (!call) return { kind: 'unresolved', reason: 'schema' };
  return buildRequestRef(call, target.value, checker, ts);
};

export const analyzeParamFromPosition = (
  program: TSProgram,
  ts: TypeScriptModule,
  pos: Position,
): RequestSchemaRef => {
  const sourceFile = program.getSourceFile(pos.sourceFile);
  if (!sourceFile) return { kind: 'none' };
  const offset = ts.getPositionOfLineAndCharacter(sourceFile, pos.line - 1, pos.column - 1);
  const param = findParameterAtPosition(sourceFile, offset, ts);
  if (!param?.initializer) return { kind: 'none' };
  return analyzeInitializer(unwrap(param.initializer, ts), program.getTypeChecker(), ts);
};
