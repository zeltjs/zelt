import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { analyzeParamFromPosition } from './analyze-handler.lib';

const fileName = resolve(__dirname, 'controller.ts');

const analyze = (expressions: readonly string[], strictNullChecks = true) => {
  const source = `
    import { request as read } from '@zeltjs/core';
    import { RequestSchema as Imported } from './test/fixtures/schemas';
    import * as core from '@zeltjs/core';
    export const Schema = {
      '~standard': { version: 1 as const, vendor: 'test', validate: (value: unknown) => ({ value }) },
    };
    const Local = Schema;
    const Renamed = Schema;
    export { Renamed as Public };
    const TypeOnly = Schema;
    export type { TypeOnly };
    declare const json: { target: 'json' } | undefined;
    declare const form: { target: 'form' } | undefined;
    declare const optional: { target?: 'form' };
    declare const required: { target: 'form' };
    const options = { target: 'form' } as const;
    const request = <T>(value: T) => value;
    const wrap = (other: unknown) => read(Schema, options);
    class Controller {
      ${expressions.map((expr, i) => `method${i}(req = ${expr}) {}`).join('\n')}
    }
  `;
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ESNext,
    types: [],
    strictNullChecks,
  };
  const host = ts.createCompilerHost(options);
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram([fileName], options, {
    ...host,
    getSourceFile: (path, ...args) =>
      path === fileName ? sourceFile : host.getSourceFile(path, ...args),
  });
  expect(program.getSemanticDiagnostics(sourceFile).map((d) => d.messageText)).toEqual([]);
  const controller = sourceFile.statements.find(ts.isClassDeclaration);
  const params = controller?.members
    .filter(ts.isMethodDeclaration)
    .flatMap((method) => [...method.parameters]);
  return params?.map((param) => {
    const pos = sourceFile.getLineAndCharacterOfPosition(param.getStart());
    return analyzeParamFromPosition(program, ts, {
      sourceFile: fileName,
      line: pos.line + 1,
      column: pos.character + 1,
    });
  });
};

const named = (target: 'form' | 'json') => ({
  kind: 'named',
  source: { kind: 'local', filePath: fileName, exportName: 'Schema' },
  target,
});

describe('analyzeParamFromPosition', () => {
  it('keeps the public name of a re-export under an import alias', () => {
    expect(analyze(['read(Imported)'])).toEqual([
      {
        ...named('json'),
        source: {
          kind: 'import',
          importer: fileName,
          specifier: './test/fixtures/schemas',
          exportName: 'RequestSchema',
        },
      },
    ]);
  });

  it('resolves local schemas only through named value exports', () => {
    expect(analyze(['read(Local)', 'read(Renamed)', 'read(TypeOnly)'])).toEqual([
      { kind: 'unresolved', reason: 'schema' },
      { ...named('json'), source: { kind: 'local', filePath: fileName, exportName: 'Public' } },
      { kind: 'unresolved', reason: 'schema' },
    ]);
  });

  it('reads the inferred target through aliases, namespace imports and spreads', () => {
    expect(
      analyze([
        'read(Schema)',
        'read(Schema, {})',
        'read(Schema, undefined)',
        'read(Schema, json)',
        '(core.request((Schema), options))',
        "read(Schema, { ...options, target: 'json' })",
        "read(Schema, { target: 'form' } satisfies typeof options)",
      ]),
    ).toEqual([
      named('json'),
      named('json'),
      named('json'),
      named('json'),
      named('form'),
      named('json'),
      named('form'),
    ]);
  });

  it('distinguishes an uncertain target from a missing schema reference', () => {
    expect(
      analyze([
        'read(Schema, form)',
        'read(Schema, optional)',
        'wrap(Schema)',
        'request(Schema)',
        'read()',
      ]),
    ).toEqual([
      { kind: 'unresolved', reason: 'target' },
      { kind: 'unresolved', reason: 'target' },
      { kind: 'unresolved', reason: 'schema' },
      { kind: 'none' },
      { kind: 'none' },
    ]);
  });

  it('keeps optional form ambiguous even without strict null checks', () => {
    expect(
      analyze(
        ['read(Schema, optional)', 'read(Schema, required)', 'read(Schema, undefined)'],
        false,
      ),
    ).toEqual([{ kind: 'unresolved', reason: 'target' }, named('form'), named('json')]);
  });
});
