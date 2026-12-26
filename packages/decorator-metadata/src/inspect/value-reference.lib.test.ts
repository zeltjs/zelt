import { resolve } from 'node:path';
import * as ts from 'typescript';
import { expect, it } from 'vitest';
import { getValueReference } from './value-reference.lib';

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
      getValueReference(expression, checker, ts).match(
        (source) => source,
        (error) => error.code,
      ),
    );
  });
  expect(results).toEqual([
    { kind: 'import', importer: fileName, specifier: 'neverthrow', exportName: 'ok' },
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
      import { Public as B } from './generated';
      import { Public as C } from 'untyped-pkg';
      import { Public as D } from './source.js';
      import { OnlyType } from './types';
      A; B; C; D;
      type T = OnlyType;
    `,
    ],
    [resolve(root, 'types.ts'), 'export interface OnlyType {}'],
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
  const program = ts.createProgram([fileName], options, {
    ...ts.createCompilerHost(options),
    fileExists: (path) => files.has(path),
    readFile: (path) => files.get(path),
    directoryExists: () => true,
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
    .map(({ expression }) => getValueReference(expression, checker, ts).unwrapOr(null));
  expect(results).toEqual(
    ['./compiled.js', './generated', 'untyped-pkg', './source.js'].map((specifier) => ({
      kind: 'import',
      importer: fileName,
      specifier,
      exportName: 'Public',
    })),
  );
  const alias = program.getSourceFile(fileName)?.statements.find(ts.isTypeAliasDeclaration);
  if (!alias || !ts.isTypeReferenceNode(alias.type) || !ts.isIdentifier(alias.type.typeName)) {
    throw new Error('Missing type reference');
  }
  expect(getValueReference(alias.type.typeName, checker, ts).isErr()).toBe(true);
});
