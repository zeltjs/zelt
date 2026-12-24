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

const barrelExport = (
  path: Expression,
  exportName: string,
  checker: TypeChecker,
): ValueSource | undefined => {
  // A barrel can expose a named binding for a default export or an external package.
  const file = checker.getSymbolAtLocation(path)?.valueDeclaration?.getSourceFile();
  return file && !file.isDeclarationFile ? { filePath: file.fileName, exportName } : undefined;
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
  const value = checker.getAliasedSymbol(symbol);
  if (!value.valueDeclaration) return undefined;
  // Package exports can point to private files or declarations that cannot be imported at runtime.
  const exportName = specifier.propertyName?.text ?? specifier.name.text;
  if (!path.text.startsWith('.')) return { filePath: path.text, exportName };
  return namedExport(value, checker, ts) ?? barrelExport(path, exportName, checker);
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
