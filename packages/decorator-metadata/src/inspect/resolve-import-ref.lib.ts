import type { Declaration, Expression, Program } from 'typescript';

import type { ImportRef } from './ast.lib';

type Compiler = { readonly ts: typeof import('typescript'); readonly program: Program };
export const resolveImportRef = (
  { ts, program }: Compiler,
  expr: Expression,
): ImportRef | undefined => {
  const binding = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
  if (!ts.isIdentifier(binding)) return undefined;
  const decl = program.getTypeChecker().getSymbolAtLocation(binding)?.declarations?.[0];
  if (!decl) return undefined;
  const exportName = bindingName(ts, decl, expr);
  if (!exportName) return undefined;
  const statement = ts.findAncestor(decl, ts.isImportDeclaration);
  if (!statement || !ts.isStringLiteral(statement.moduleSpecifier)) return undefined;
  return { specifier: statement.moduleSpecifier.text, exportName };
};

const bindingName = (
  ts: Compiler['ts'],
  decl: Declaration,
  expr: Expression,
): string | undefined => {
  if (ts.isNamespaceImport(decl) && ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isImportSpecifier(decl) && ts.isIdentifier(expr))
    return (decl.propertyName ?? decl.name).text;
  return undefined;
};
