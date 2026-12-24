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

it('keeps runtime imports even when TypeScript sees a different file or no declaration', () => {
  const root = resolve(__dirname, 'app');
  const fileName = resolve(root, 'controller.ts');
  const files = new Map([
    [
      fileName,
      `
      import { Public as A } from './compiled.js';
      import { Public as B } from './generated.js';
      import { Public as C } from 'untyped-pkg';
      import { Public as D } from './source.js';
      A; B; C; D;
    `,
    ],
    [resolve(root, 'compiled.ts'), 'const Internal = 1; export { Internal as Public };'],
    [resolve(root, 'compiled.js'), 'export const Public = 1;'],
    [resolve(root, 'generated.d.ts'), 'export declare const Public: number;'],
    [resolve(root, 'generated.js'), 'export const Public = 2;'],
    [resolve(root, 'node_modules/untyped-pkg/index.js'), 'export const Public = 3;'],
    [resolve(root, 'source.ts'), 'export const Public = 4;'],
  ]);
  const options = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
    noLib: true,
  };
  const sys = {
    ...ts.sys,
    fileExists: (path: string) => files.has(path),
    readFile: (path: string) => files.get(path),
    directoryExists: () => true,
  };
  const program = ts.createProgram([fileName], options, {
    ...ts.createCompilerHost(options),
    fileExists: sys.fileExists,
    readFile: sys.readFile,
    directoryExists: sys.directoryExists,
    getSourceFile: (path) => {
      const text = files.get(path);
      return text === undefined
        ? undefined
        : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    },
  });
  const checker = program.getTypeChecker();
  const results = program
    .getSourceFile(fileName)
    ?.statements.filter(ts.isExpressionStatement)
    .map(({ expression }) => getValueSource(expression, checker, { ...ts, sys }).unwrapOr(null));
  expect(results).toEqual([
    { filePath: resolve(root, 'compiled.js'), exportName: 'Public' },
    { filePath: resolve(root, 'generated.js'), exportName: 'Public' },
    { filePath: 'untyped-pkg', exportName: 'Public' },
    { filePath: resolve(root, 'source.ts'), exportName: 'Public' },
  ]);
});
