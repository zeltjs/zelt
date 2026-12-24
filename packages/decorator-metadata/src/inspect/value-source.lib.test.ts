import { resolve } from 'node:path';
import * as ts from 'typescript';
import { expect, it } from 'vitest';
import { getValueSource } from './value-source.lib';

it('keeps public package names and resolves shadowed identifiers by symbol', () => {
  const fileName = resolve(__dirname, 'consumer.ts');
  const file = ts.createSourceFile(
    fileName,
    `
      import { ok as success } from 'neverthrow';
      import type { err } from 'neverthrow';
      success;
      function inner(success: unknown) { success; }
      err;
    `,
    ts.ScriptTarget.Latest,
    true,
  );
  const options = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    noLib: true,
  };
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([fileName], options, {
    ...host,
    getSourceFile: (path, ...args) =>
      path === fileName ? file : host.getSourceFile(path, ...args),
  });
  const checker = program.getTypeChecker();
  const results = file.statements.flatMap((statement) => {
    const statements: readonly ts.Statement[] = ts.isFunctionDeclaration(statement)
      ? (statement.body?.statements ?? [])
      : [statement];
    return statements.filter(ts.isExpressionStatement).map(({ expression }) =>
      getValueSource(expression, checker, ts).match(
        (source) => source,
        (error) => error.code,
      ),
    );
  });
  expect(results).toEqual([
    { filePath: 'neverthrow', exportName: 'ok' },
    'EXPORT_NOT_FOUND',
    'EXPORT_NOT_FOUND',
  ]);
});
