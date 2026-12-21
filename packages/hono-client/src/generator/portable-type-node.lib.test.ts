import { resolve } from 'node:path';

import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPortableTypeNode } from './portable-type-node.lib';

const tsconfig = resolve(__dirname, '../../tsconfig.json');
const testTimeout = 30_000;

describe('buildPortableTypeNode', () => {
  let ts: typeof import('typescript');
  let baseOptions: import('typescript').CompilerOptions;

  beforeAll(async () => {
    const result = await getOrCreateProgram(tsconfig);
    if (result.isErr()) throw new Error(result.error.message);
    ts = result.value.ts;
    baseOptions = result.value.program.getCompilerOptions();
  }, testTimeout);

  const compileAndPrintAll = <const TNames extends readonly string[]>(
    source: string,
    aliasNames: TNames,
  ): Record<TNames[number], string> => {
    const fileName = resolve(__dirname, '__type_node_test.ts');
    const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
    const host = ts.createCompilerHost(baseOptions);
    const origGet = host.getSourceFile.bind(host);
    const origExists = host.fileExists.bind(host);
    const origRead = host.readFile.bind(host);
    host.getSourceFile = (name, version, onError, shouldCreate) =>
      name === fileName ? sourceFile : origGet(name, version, onError, shouldCreate);
    host.fileExists = (name) => name === fileName || origExists(name);
    host.readFile = (name) => (name === fileName ? source : origRead(name));

    const opts = { ...baseOptions };
    delete opts.rootDir;
    delete opts.composite;

    const program = ts.createProgram({ rootNames: [fileName], options: opts, host });
    const checker = program.getTypeChecker();
    const outSf = ts.createSourceFile(
      '__out.ts',
      '',
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });

    const printedMap: Record<string, string> = {};
    const checkLines: string[] = [];
    for (const aliasName of aliasNames) {
      const alias = sourceFile.statements.find(
        (stmt): stmt is import('typescript').TypeAliasDeclaration =>
          ts.isTypeAliasDeclaration(stmt) && stmt.name.text === aliasName,
      );
      if (!alias) throw new Error(`Alias ${aliasName} not found`);

      const built = buildPortableTypeNode(checker.getTypeAtLocation(alias), {
        checker,
        program,
        anchorNode: alias,
        ts,
      });
      expect(built.ok).toBe(true);
      if (!built.ok) throw new Error(built.message);

      const printed = printer.printNode(ts.EmitHint.Unspecified, built.value, outSf);
      printedMap[aliasName] = printed;
      checkLines.push(`export type Out_${aliasName} = ${printed};`);
    }

    // Verify all generated types compile without syntax or semantic diagnostics.
    const checkFileName = resolve(__dirname, '__type_node_output_check.ts');
    const checkSource = `${checkLines.join('\n')}\n`;
    const checkSf = ts.createSourceFile(checkFileName, checkSource, ts.ScriptTarget.Latest, true);
    const checkHost = ts.createCompilerHost(baseOptions);
    const origCheckGet = checkHost.getSourceFile.bind(checkHost);
    const origCheckExists = checkHost.fileExists.bind(checkHost);
    const origCheckRead = checkHost.readFile.bind(checkHost);
    checkHost.getSourceFile = (name, version, onError, shouldCreate) =>
      name === checkFileName ? checkSf : origCheckGet(name, version, onError, shouldCreate);
    checkHost.fileExists = (name) => name === checkFileName || origCheckExists(name);
    checkHost.readFile = (name) => (name === checkFileName ? checkSource : origCheckRead(name));

    const checkProgram = ts.createProgram({
      rootNames: [checkFileName],
      options: opts,
      host: checkHost,
    });
    const diagnostics = [
      ...checkProgram.getSyntacticDiagnostics(checkSf),
      ...checkProgram.getSemanticDiagnostics(checkSf),
    ].map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(diagnostics).toEqual([]);

    return printedMap as Record<TNames[number], string>;
  };

  it(
    'expands template literal and string mapping placeholders with brand stripping',
    () => {
      const dollar = '$';
      const source = [
        'declare const BrandSym: unique symbol;',
        'type ExtId = string & { readonly [BrandSym]: "ext" };',
        `type Tpl = \`y-${dollar}{ExtId}\`;`,
        'type Upper = Uppercase<ExtId>;',
      ].join('\n');

      const out = compileAndPrintAll(source, ['Tpl', 'Upper']);
      expect(out.Tpl).toBe(`\`y-${dollar}{string}\``);
      expect(out.Upper).toBe(`Uppercase<\`${dollar}{string}\`>`);
    },
    testTimeout,
  );

  it(
    'parenthesizes function types inside unions',
    () => {
      const out = compileAndPrintAll('type FnUnion = (() => string) | (() => number);', [
        'FnUnion',
      ]);
      expect(out.FnUnion).toBe('(() => string) | (() => number)');
    },
    testTimeout,
  );

  it(
    'reflects resolved readonly modifiers added or removed by mapped types and omits redundant readonly on single literals',
    () => {
      const source = [
        'type Added = Readonly<{ a: string; code: "OK" }>;',
        'type Removed = { -readonly [K in keyof { readonly a: string }]: { readonly a: string }[K] };',
      ].join('\n');

      const out = compileAndPrintAll(source, ['Added', 'Removed']);
      expect(out.Added).toContain('readonly a: string;');
      expect(out.Added).toContain('code: "OK";');
      expect(out.Added).not.toContain('readonly code');

      expect(out.Removed).toContain('a: string;');
      expect(out.Removed).not.toContain('readonly a');
    },
    testTimeout,
  );

  it(
    'preserves optional parameters, rest parameters, generic type parameters, and overloaded signatures',
    () => {
      const source = [
        'type OptFn = (a?: string) => void;',
        'type RestFn = (...args: number[]) => void;',
        'type ArrayFn = (args: number[]) => void;',
        'type GenericFn = <T extends string = "a">(arg: T) => T;',
        'type Overloaded = { (x: string): number; (x: number): string };',
      ].join('\n');

      const out = compileAndPrintAll(source, [
        'OptFn',
        'RestFn',
        'ArrayFn',
        'GenericFn',
        'Overloaded',
      ]);
      expect(out.OptFn).toContain('a?:');
      expect(out.RestFn).toBe('(...args: number[]) => void');
      expect(out.ArrayFn).toBe('(args: number[]) => void');
      expect(out.GenericFn).toBe('<T extends string = "a">(arg: T) => T');
      expect(out.Overloaded).toContain('(x: string): number;');
      expect(out.Overloaded).toContain('(x: number): string;');
    },
    testTimeout,
  );

  it(
    'preserves string literal types containing import() or readonly text verbatim',
    () => {
      const source = [
        'type Literal = {',
        '  sample: "import(\'/vendor/node_modules/hono/dist/types/types\').BlankEnv";',
        '  snippet: "readonly x: 1;";',
        '};',
      ].join('\n');

      const out = compileAndPrintAll(source, ['Literal']);
      expect(out.Literal).toContain(
        '"import(\'/vendor/node_modules/hono/dist/types/types\').BlankEnv"',
      );
      expect(out.Literal).toContain('"readonly x: 1;"');
    },
    testTimeout,
  );
});
