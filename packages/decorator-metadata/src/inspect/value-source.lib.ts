import { dirname, resolve } from 'node:path';
import type { Result } from 'neverthrow';
import { err, ok } from 'neverthrow';
import type { Expression, TypeChecker } from 'typescript';
import type { InspectError, ValueSource } from './inspect.types';

type TSSymbol = import('typescript').Symbol;
type TypeScriptModule = typeof import('typescript');

const namedExport = (
  value: TSSymbol,
  checker: TypeChecker,
  ts: TypeScriptModule,
): ValueSource | undefined => {
  const file = value.valueDeclaration?.getSourceFile();
  if (!file || file.isDeclarationFile) return undefined;
  const module = checker.getSymbolAtLocation(file);
  if (!module) return undefined;
  const symbol = checker.getExportSymbolOfSymbol(value);
  const exported = checker.getExportsOfModule(module).find((candidate) => {
    if (candidate.name === 'default') return false;
    if (candidate === symbol) return true;
    return candidate.declarations?.some(
      (decl) =>
        ts.isExportSpecifier(decl) &&
        !ts.isTypeOnlyExportDeclaration(decl) &&
        checker.getExportSpecifierLocalTargetSymbol(decl) === symbol,
    );
  });
  return exported && { filePath: file.fileName, exportName: exported.name };
};

const importPath = (
  path: import('typescript').StringLiteral,
  checker: TypeChecker,
  ts: TypeScriptModule,
): string | undefined => {
  if (!path.text.startsWith('.')) return path.text;
  // TypeScript can substitute a source or declaration file for the emitted JavaScript.
  const runtimePath = resolve(dirname(path.getSourceFile().fileName), path.text);
  if (/\.[cm]?js$/.test(path.text) && ts.sys.fileExists(runtimePath)) return runtimePath;
  const file = checker.getSymbolAtLocation(path)?.valueDeclaration?.getSourceFile();
  return file && !file.isDeclarationFile ? file.fileName : undefined;
};

const resolveValue = (
  symbol: TSSymbol,
  checker: TypeChecker,
  ts: TypeScriptModule,
): ValueSource | undefined => {
  const specifier = symbol.declarations?.find(ts.isImportSpecifier);
  if (!specifier) return namedExport(symbol, checker, ts);
  if (ts.isTypeOnlyImportDeclaration(specifier)) return undefined;
  const path = specifier.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(path)) return undefined;
  const filePath = importPath(path, checker, ts);
  const exportName = specifier.propertyName?.text ?? specifier.name.text;
  return filePath ? { filePath, exportName } : undefined;
};

export const getValueSource = (
  expression: Expression,
  checker: TypeChecker,
  ts: TypeScriptModule,
): Result<ValueSource, InspectError> => {
  const symbol = ts.isIdentifier(expression) && checker.getSymbolAtLocation(expression);
  const source = symbol && resolveValue(symbol, checker, ts);
  return source
    ? ok(source)
    : err({
        code: 'EXPORT_NOT_FOUND',
        message: `Cannot resolve named value export for ${expression.getText()}`,
      });
};
