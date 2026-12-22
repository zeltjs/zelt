import { dirname, resolve } from 'node:path';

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

  type CompileOptions = {
    readonly allowedPackages?: readonly string[];
    readonly virtualFiles?: Readonly<Record<string, string>>;
  };

  const collectVirtualDirs = (paths: Iterable<string>): ReadonlySet<string> => {
    const dirs = new Set<string>();
    for (const filePath of paths) {
      let current = dirname(filePath);
      while (!dirs.has(current)) {
        dirs.add(current);
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    return dirs;
  };

  const createVirtualProgram = (
    entryFile: string,
    source: string,
    virtualFiles: Readonly<Record<string, string>> = {},
  ) => {
    const files = new Map<string, string>([[entryFile, source], ...Object.entries(virtualFiles)]);
    const virtualDirs = collectVirtualDirs(files.keys());
    const sourceFiles = new Map<string, import('typescript').SourceFile>();
    for (const [name, content] of files) {
      sourceFiles.set(name, ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true));
    }

    const host = ts.createCompilerHost(baseOptions);
    const origGet = host.getSourceFile.bind(host);
    const origExists = host.fileExists.bind(host);
    const origRead = host.readFile.bind(host);
    const origDirExists = host.directoryExists?.bind(host);
    const origRealpath = host.realpath?.bind(host);
    host.getSourceFile = (name, version, onError, shouldCreate) =>
      sourceFiles.get(name) ?? origGet(name, version, onError, shouldCreate);
    host.fileExists = (name) => files.has(name) || origExists(name);
    host.readFile = (name) => files.get(name) ?? origRead(name);
    host.directoryExists = (dir) => virtualDirs.has(dir) || (origDirExists?.(dir) ?? false);
    host.realpath = (p) => (files.has(p) || virtualDirs.has(p) ? p : (origRealpath?.(p) ?? p));

    const opts = { ...baseOptions };
    delete opts.rootDir;
    delete opts.composite;

    const program = ts.createProgram({ rootNames: [entryFile], options: opts, host });
    const entrySf = sourceFiles.get(entryFile);
    if (!entrySf) throw new Error('Entry source file missing');
    return { program, entrySf, host, opts };
  };

  const findTypeAlias = (
    entrySf: import('typescript').SourceFile,
    aliasName: string,
  ): import('typescript').TypeAliasDeclaration => {
    const alias = entrySf.statements.find(
      (stmt): stmt is import('typescript').TypeAliasDeclaration =>
        ts.isTypeAliasDeclaration(stmt) && stmt.name.text === aliasName,
    );
    if (!alias) throw new Error(`Alias ${aliasName} not found`);
    return alias;
  };

  const buildAliasNode = (source: string, aliasName: string, compileOptions?: CompileOptions) => {
    const fileName = resolve(__dirname, '__type_node_test.ts');
    const { program, entrySf, host } = createVirtualProgram(
      fileName,
      source,
      compileOptions?.virtualFiles,
    );
    const checker = program.getTypeChecker();
    const alias = findTypeAlias(entrySf, aliasName);

    return buildPortableTypeNode(checker.getTypeAtLocation(alias), {
      checker,
      program,
      anchorNode: alias,
      ts,
      ...(compileOptions?.allowedPackages
        ? { allowedPackages: compileOptions.allowedPackages }
        : {}),
      moduleResolutionHost: host,
    });
  };

  const assertGeneratedTypesCompile = (
    checkLines: readonly string[],
    virtualFiles?: Readonly<Record<string, string>>,
  ) => {
    const checkFileName = resolve(__dirname, '__type_node_output_check.ts');
    const checkSource = `${checkLines.join('\n')}\n`;
    const { program: checkProgram, entrySf: checkSf } = createVirtualProgram(
      checkFileName,
      checkSource,
      virtualFiles,
    );
    const diagnostics = [
      ...checkProgram.getSyntacticDiagnostics(checkSf),
      ...checkProgram.getSemanticDiagnostics(checkSf),
    ].map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(diagnostics).toEqual([]);
  };

  const compileAndPrintAll = <const TNames extends readonly string[]>(
    source: string,
    aliasNames: TNames,
    compileOptions?: CompileOptions,
  ): Record<TNames[number], string> => {
    const fileName = resolve(__dirname, '__type_node_test.ts');
    const { program, entrySf, host } = createVirtualProgram(
      fileName,
      source,
      compileOptions?.virtualFiles,
    );
    const checker = program.getTypeChecker();
    const outSf = ts.createSourceFile(
      '__out.ts',
      '',
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );
    const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed });
    const extraAllowed = compileOptions?.allowedPackages
      ? { allowedPackages: compileOptions.allowedPackages }
      : {};

    const printedMap: Record<string, string> = {};
    const checkLines: string[] = [];
    for (const aliasName of aliasNames) {
      const alias = findTypeAlias(entrySf, aliasName);
      const built = buildPortableTypeNode(checker.getTypeAtLocation(alias), {
        checker,
        program,
        anchorNode: alias,
        ts,
        ...extraAllowed,
        moduleResolutionHost: host,
      });
      expect(built.ok).toBe(true);
      if (!built.ok) throw new Error(built.message);

      const printed = printer.printNode(ts.EmitHint.Unspecified, built.value, outSf);
      printedMap[aliasName] = printed;
      checkLines.push(`export type Out_${aliasName} = ${printed};`);
    }

    assertGeneratedTypesCompile(checkLines, compileOptions?.virtualFiles);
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

  it(
    'preserves call signatures on callable objects with properties, explicit this parameters, defaulted params, and type predicates',
    () => {
      const source = [
        'type CallableWithProp = { (x: string): number; tag: string };',
        'type OverloadedWithProp = { (x: string): number; (x: number): string; version: number };',
        'function leadingDefault(a = "a", b: number): void { void a; void b; }',
        'function trailingDefault(a: number, b = "b"): void { void a; void b; }',
        'type LeadingDefaultFn = typeof leadingDefault;',
        'type TrailingDefaultFn = typeof trailingDefault;',
        'type WithThisFn = (this: { v: string }, x: number) => string;',
        'type OverloadedWithThis = {',
        '  (this: { a: string }, x: string): number;',
        '  (this: { b: number }, x: number): string;',
        '};',
        'type IsString = (x: unknown) => x is string;',
        'type AssertsString = (x: unknown) => asserts x is string;',
        'type AssertsCond = (x: unknown) => asserts x;',
        'type ThisGuard = (this: unknown) => this is { ok: true };',
      ].join('\n');

      const out = compileAndPrintAll(source, [
        'CallableWithProp',
        'OverloadedWithProp',
        'LeadingDefaultFn',
        'TrailingDefaultFn',
        'WithThisFn',
        'OverloadedWithThis',
        'IsString',
        'AssertsString',
        'AssertsCond',
        'ThisGuard',
      ]);

      expect(out.CallableWithProp).toContain('(x: string): number;');
      expect(out.CallableWithProp).toContain('tag: string;');
      expect(out.OverloadedWithProp).toContain('(x: string): number;');
      expect(out.OverloadedWithProp).toContain('(x: number): string;');
      expect(out.OverloadedWithProp).toContain('version: number;');

      expect(out.LeadingDefaultFn).toBe('(a: string | undefined, b: number) => void');
      expect(out.TrailingDefaultFn).toContain('a: number');
      expect(out.TrailingDefaultFn).toContain('b?:');

      expect(out.WithThisFn).toContain('this: {');
      expect(out.WithThisFn).toContain('v: string;');
      expect(out.WithThisFn).toContain('x: number');
      expect(out.OverloadedWithThis).toContain('this: {');
      expect(out.OverloadedWithThis).toContain('a: string;');
      expect(out.OverloadedWithThis).toContain('b: number;');

      expect(out.IsString).toBe('(x: unknown) => x is string');
      expect(out.AssertsString).toBe('(x: unknown) => asserts x is string');
      expect(out.AssertsCond).toBe('(x: unknown) => asserts x');
      expect(out.ThisGuard).toContain('(this: unknown) => this is {');
      expect(out.ThisGuard).toContain('ok: true;');
    },
    testTimeout,
  );

  it(
    'preserves symbol-only brands from allowlisted public subpaths not re-exported by package root',
    () => {
      const pkgDir = resolve(__dirname, 'node_modules/shared-types');
      const virtualFiles = {
        [resolve(pkgDir, 'package.json')]: JSON.stringify({
          name: 'shared-types',
          exports: {
            '.': { types: './index.d.ts' },
            './ids': { types: './ids.d.ts' },
          },
        }),
        [resolve(pkgDir, 'index.d.ts')]: 'export type RootOnly = { ok: true };\n',
        [resolve(pkgDir, 'ids.d.ts')]: [
          'declare const IdBrandSym: unique symbol;',
          'export type IdBrand<T extends string> = { readonly [IdBrandSym]: T };',
        ].join('\n'),
      };
      const source = [
        "import type { IdBrand } from 'shared-types/ids';",
        'type UserId = string & IdBrand<"user">;',
      ].join('\n');

      const allowed = compileAndPrintAll(source, ['UserId'], {
        allowedPackages: ['hono', 'shared-types'],
        virtualFiles,
      });
      expect(allowed.UserId).toBe('string & import(\'shared-types/ids\').IdBrand<"user">');

      const stripped = compileAndPrintAll(source, ['UserId'], {
        allowedPackages: ['hono'],
        virtualFiles,
      });
      expect(stripped.UserId).toBe('string');

      const inlineImportSource =
        "type InlineUserId = string & import('shared-types/ids').IdBrand<'user'>;";
      const inlineAllowed = compileAndPrintAll(inlineImportSource, ['InlineUserId'], {
        allowedPackages: ['hono', 'shared-types'],
        virtualFiles,
      });
      expect(inlineAllowed.InlineUserId).toBe(
        'string & import(\'shared-types/ids\').IdBrand<"user">',
      );

      const inlineStripped = compileAndPrintAll(inlineImportSource, ['InlineUserId'], {
        allowedPackages: ['hono'],
        virtualFiles,
      });
      expect(inlineStripped.InlineUserId).toBe('string');
    },
    testTimeout,
  );

  it(
    'rejects unexpanded local type references in fallback nodes while allowing in-scope and inferred type parameters',
    () => {
      const rejected = buildAliasNode(
        [
          'type LocalMarker = { tag: string };',
          'type Unexpanded = <T>(x: T) => T extends LocalMarker ? 1 : 2;',
        ].join('\n'),
        'Unexpanded',
      );
      expect(rejected.ok).toBe(false);
      if (!rejected.ok) {
        expect(rejected.message).toContain('Unsupported unexpanded type reference');
        expect(rejected.message).toContain('LocalMarker');
      }

      const out = compileAndPrintAll(
        'type AllowedGeneric = <T>(x: T) => T extends Array<infer U> ? U : T;',
        ['AllowedGeneric'],
      );
      expect(out.AllowedGeneric).toContain('infer U');
    },
    testTimeout,
  );
});
