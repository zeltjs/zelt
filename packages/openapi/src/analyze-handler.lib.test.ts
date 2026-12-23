import type { Position } from '@zeltjs/decorator-metadata/inspect';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { resolveRequestSchemaRef } from './analyze-handler.lib';

const fileName = '/virtual/controller.ts';

const findFirstParameter = (sourceFile: ts.SourceFile): ts.ParameterDeclaration => {
  const visit = (node: ts.Node): ts.ParameterDeclaration | undefined => {
    if (ts.isParameter(node)) return node;
    return ts.forEachChild(node, visit);
  };
  const param = visit(sourceFile);
  if (!param) throw new Error('parameter not found');
  return param;
};

const analyzeSource = (source: string) => {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const param = findFirstParameter(sourceFile);
  const pos = ts.getLineAndCharacterOfPosition(sourceFile, param.getStart(sourceFile));
  const core = ts.createSourceFile(
    '/virtual/core.ts',
    `
    declare module '@zeltjs/core' {
      export function request(schema: unknown, options?: { target?: 'json' | 'form' }): unknown;
    }
  `,
    ts.ScriptTarget.Latest,
    true,
  );
  const options = { noLib: true, noResolve: true, strict: true };
  const host = ts.createCompilerHost(options);
  const sources = new Map([
    [fileName, sourceFile],
    [core.fileName, core],
  ]);
  host.getSourceFile = (path) => sources.get(path);
  const program = ts.createProgram([...sources.keys()], options, host);

  return resolveRequestSchemaRef(program, ts, [
    {
      pos: {
        sourceFile: fileName,
        line: pos.line + 1,
        column: pos.character + 1,
      } satisfies Position,
    },
  ]);
};

describe('resolveRequestSchemaRef', () => {
  it('detects request() imported from @zeltjs/core', () => {
    const ref = analyzeSource(`
      import { request } from '@zeltjs/core';
      const Schema = {};
      class Controller {
        create(req = request(Schema, { target: 'form' })) {}
      }
    `);

    expect(ref).toEqual({
      kind: 'valibot-named',
      modulePath: fileName,
      exportName: 'Schema',
      target: 'form',
    });
  });

  it('detects aliased request() imported from @zeltjs/core', () => {
    const ref = analyzeSource(`
      import { request as coreRequest } from '@zeltjs/core';
      const Schema = {};
      class Controller {
        create(req = coreRequest(Schema)) {}
      }
    `);

    expect(ref).toEqual({
      kind: 'valibot-named',
      modulePath: fileName,
      exportName: 'Schema',
      target: 'json',
    });
  });

  it('recognizes a parenthesized namespace call and an imported schema alias', () => {
    const ref = analyzeSource(`
      import * as core from '@zeltjs/core';
      import { Body as Input } from './schema';
      class Controller {
        create(req = ((core.request)((Input), (({ target: 'form' }))))) {}
      }
    `);
    expect(ref).toEqual({
      kind: 'valibot-named',
      modulePath: '/virtual/schema.ts',
      exportName: 'Body',
      target: 'form',
    });
  });

  it.each([
    ["{ target: 'form' } as const", 'form'],
    ["{ target: 'form' } satisfies Options", 'form'],
    ['formOptions', 'form'],
    ["{ target: 'form', ...jsonOptions }", 'json'],
    ["{ ...jsonOptions, target: 'form' }", 'form'],
    ['getOptions()', 'form'],
    ['{}', 'json'],
    ['dynamic', undefined],
    ["{ target: 'form', ...dynamic }", undefined],
  ])('uses the inferred target for %s', (options, target) => {
    const ref = analyzeSource(`
      import { request } from '@zeltjs/core';
      type Options = { target: 'form' | 'json' };
      const Schema = {};
      const formOptions = { target: 'form' } as const;
      const jsonOptions = { target: 'json' } as const;
      declare const dynamic: Options;
      declare function getOptions(): typeof formOptions;
      class Controller { create(req = request(Schema, ${options})) {} }
    `);
    expect(ref).toMatchObject({ kind: 'valibot-named', target });
  });

  it('ignores local functions named request()', () => {
    const ref = analyzeSource(`
      const request = <T>(value: T): T => value;
      const Schema = {};
      class Controller {
        create(req = request(Schema)) {}
      }
    `);

    expect(ref).toEqual({ kind: 'none' });
  });

  it('ignores request() imported from @zeltjs/validator-valibot', () => {
    const ref = analyzeSource(`
      import { request } from '@zeltjs/validator-valibot';
      const Schema = {};
      class Controller {
        create(req = request(Schema)) {}
      }
    `);

    expect(ref).toEqual({ kind: 'none' });
  });
});
