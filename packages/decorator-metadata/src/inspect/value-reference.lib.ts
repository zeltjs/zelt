import type { Result } from 'neverthrow';
import { err, ok } from 'neverthrow';
import type { Expression, TypeChecker } from 'typescript';
import type { InspectError, ValueReference } from './inspect.types';

type TSSymbol = import('typescript').Symbol;
type TypeScriptModule = typeof import('typescript');

const namedExport = (
  value: TSSymbol,
  checker: TypeChecker,
  ts: TypeScriptModule,
): ValueReference | undefined => {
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
  return exported && { kind: 'local', filePath: file.fileName, exportName: exported.name };
};

const resolveValue = (
  symbol: TSSymbol,
  checker: TypeChecker,
  ts: TypeScriptModule,
): ValueReference | undefined => {
  const specifier = symbol.declarations?.find(ts.isImportSpecifier);
  if (!specifier) return namedExport(symbol, checker, ts);
  if (ts.isTypeOnlyImportDeclaration(specifier)) return undefined;
  const path = specifier.parent.parent.parent.moduleSpecifier;
  if (!ts.isStringLiteral(path)) return undefined;
  const target = checker.getAliasedSymbol(symbol);
  if (!(target.flags & ts.SymbolFlags.Value)) return undefined;
  return {
    kind: 'import',
    importer: path.getSourceFile().fileName,
    specifier: path.text,
    exportName: specifier.propertyName?.text ?? specifier.name.text,
  };
};

export const getValueReference = (
  expression: Expression,
  checker: TypeChecker,
  ts: TypeScriptModule,
): Result<ValueReference, InspectError> => {
  const symbol = ts.isIdentifier(expression) && checker.getSymbolAtLocation(expression);
  const source = symbol && resolveValue(symbol, checker, ts);
  return source
    ? ok(source)
    : err({
        code: 'EXPORT_NOT_FOUND',
        message: `Cannot resolve named value export for ${expression.getText()}`,
      });
};
