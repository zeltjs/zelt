import assert from 'node:assert/strict';

type TS = typeof import('typescript');
type Checker = import('typescript').TypeChecker;
type Type = import('typescript').Type;

export const readTypeScriptLiteral = (
  value: string | number,
  { ts, checker }: { readonly ts: TS; readonly checker: Checker },
): Type => {
  // Parsed nodes work with the public checker API on TypeScript 5.0.
  const source = ts.createSourceFile(
    'graphql-literal.ts',
    `type Literal = ${JSON.stringify(value)};`,
    ts.ScriptTarget.ESNext,
    true,
  );
  const [declaration] = source.statements;
  assert(declaration && ts.isTypeAliasDeclaration(declaration));
  return checker.getTypeFromTypeNode(declaration.type);
};
