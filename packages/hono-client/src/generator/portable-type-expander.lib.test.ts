import { dirname, resolve } from 'node:path';

import { getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import { beforeAll, describe, expect, it } from 'vitest';
import { expandPortableTypeNode } from './portable-type-expander.lib';

const tsconfig = resolve(__dirname, '../../tsconfig.json');
const testTimeout = 30_000;
const anchorSource = 'export type __PortableAnchor = unknown;\n';

describe('expandPortableTypeNode', () => {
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

  const createVirtualHost = (
    files: ReadonlyMap<string, string>,
    sourceFiles: ReadonlyMap<string, import('typescript').SourceFile>,
  ): import('typescript').CompilerHost => {
    const virtualDirs = collectVirtualDirs(files.keys());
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
    return host;
  };

  const createVirtualProgram = (
    entryFile: string,
    source: string,
    virtualFiles: Readonly<Record<string, string>> = {},
  ) => {
    const anchorFile = resolve(dirname(entryFile), '__portable_anchor.ts');
    const files = new Map<string, string>([
      [entryFile, source],
      [anchorFile, anchorSource],
      ...Object.entries(virtualFiles),
    ]);
    const sourceFiles = new Map<string, import('typescript').SourceFile>();
    for (const [name, content] of files) {
      sourceFiles.set(name, ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true));
    }

    const opts = { ...baseOptions };
    delete opts.rootDir;
    delete opts.composite;

    const program = ts.createProgram({
      rootNames: [entryFile, anchorFile],
      options: opts,
      host: createVirtualHost(files, sourceFiles),
    });
    const entrySf = sourceFiles.get(entryFile);
    const anchorNode = program.getSourceFile(anchorFile)?.statements[0];
    if (!entrySf || !anchorNode) throw new Error('Virtual source file missing');
    return { program, entrySf, anchorNode };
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
    const { program, entrySf, anchorNode } = createVirtualProgram(
      fileName,
      source,
      compileOptions?.virtualFiles,
    );
    const checker = program.getTypeChecker();
    const alias = findTypeAlias(entrySf, aliasName);

    return expandPortableTypeNode(checker.getTypeAtLocation(alias), {
      checker,
      program,
      anchorNode,
      ts,
      ...(compileOptions?.allowedPackages
        ? { allowedPackages: compileOptions.allowedPackages }
        : {}),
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
    const { program, entrySf, anchorNode } = createVirtualProgram(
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
      const built = expandPortableTypeNode(checker.getTypeAtLocation(alias), {
        checker,
        program,
        anchorNode,
        ts,
        ...extraAllowed,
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
    'parenthesizes function and constructor types inside unions and preserves named tuple labels',
    () => {
      const source = [
        'interface LocalDto { a: string }',
        'type FnUnion = (() => string) | (() => number);',
        'type NamedTuple = readonly [first: LocalDto, second?: LocalDto, ...rest: LocalDto[]];',
      ].join('\n');
      const out = compileAndPrintAll(source, ['FnUnion', 'NamedTuple']);
      expect(out.FnUnion).toBe('(() => string) | (() => number)');
      expect(out.NamedTuple).toContain('first:');
      expect(out.NamedTuple).toContain('second?:');
      expect(out.NamedTuple).toContain('...rest:');
      expect(out.NamedTuple).not.toContain('LocalDto');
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
    'preserves signatures, params, this, predicates, construct signatures, and const type params via TS builder',
    () => {
      const source = [
        'interface LocalDto { tag: string }',
        'type OptFn = (a?: string) => void;',
        'type RestFn = (...args: number[]) => void;',
        'type ArrayFn = (args: number[]) => void;',
        'type GenericFn = <T extends string = "a">(arg: T) => T;',
        'type Overloaded = { (x: string): number; (x: number): string };',
        'type CallableWithProp = { (x: string): number; tag: string };',
        'function leadingDefault(a = "a", b: number): void { void a; void b; }',
        'function leadingDefaultCb(cb = () => 1, b: number): void { void cb; void b; }',
        'function trailingDefault(a: number, b = "b"): void { void a; void b; }',
        'type LeadingDefaultFn = typeof leadingDefault;',
        'type LeadingDefaultCbFn = typeof leadingDefaultCb;',
        'type TrailingDefaultFn = typeof trailingDefault;',
        'type WithThisFn = (this: { v: LocalDto }, x: number) => string;',
        'type IsGuard = (x: unknown) => x is LocalDto;',
        'type AssertsGuard = (x: unknown) => asserts x is LocalDto;',
        'type AssertsCond = (x: unknown) => asserts x;',
        'type ThisGuard = (this: unknown) => this is { ok: true };',
        'type PureCtor = new (x: number) => LocalDto;',
        'type AbstractCtor = abstract new (x: string) => LocalDto;',
        'type CtorWithProp = { new (x: number): LocalDto; version: number };',
        'type ConstFn = <const T extends LocalDto = LocalDto>(x: T) => T;',
      ].join('\n');

      const out = compileAndPrintAll(source, [
        'OptFn',
        'RestFn',
        'ArrayFn',
        'GenericFn',
        'Overloaded',
        'CallableWithProp',
        'LeadingDefaultFn',
        'LeadingDefaultCbFn',
        'TrailingDefaultFn',
        'WithThisFn',
        'IsGuard',
        'AssertsGuard',
        'AssertsCond',
        'ThisGuard',
        'PureCtor',
        'AbstractCtor',
        'CtorWithProp',
        'ConstFn',
      ]);

      expect(out.OptFn).toContain('a?:');
      expect(out.RestFn).toBe('(...args: number[]) => void');
      expect(out.ArrayFn).toBe('(args: number[]) => void');
      expect(out.GenericFn).toBe('<T extends string = "a">(arg: T) => T');
      expect(out.Overloaded).toContain('(x: string): number;');
      expect(out.Overloaded).toContain('(x: number): string;');
      expect(out.CallableWithProp).toContain('(x: string): number;');
      expect(out.CallableWithProp).toContain('tag: string;');
      expect(out.LeadingDefaultFn).toBe('(a: string | undefined, b: number) => void');
      expect(out.LeadingDefaultCbFn).toBe('(cb: (() => number) | undefined, b: number) => void');
      expect(out.TrailingDefaultFn).toContain('b?:');
      expect(out.WithThisFn).toContain('this: {');
      expect(out.WithThisFn).not.toContain('LocalDto');
      expect(out.IsGuard).toContain('x is {');
      expect(out.IsGuard).not.toContain('LocalDto');
      expect(out.AssertsGuard).toContain('asserts x is {');
      expect(out.AssertsCond).toBe('(x: unknown) => asserts x');
      expect(out.ThisGuard).toContain('(this: unknown) => this is {');
      expect(out.PureCtor).toContain('new (x: number) => {');
      expect(out.AbstractCtor).toContain('abstract new (x: string) => {');
      expect(out.CtorWithProp).toContain('new (x: number): {');
      expect(out.CtorWithProp).toContain('version: number;');
      expect(out.ConstFn).toContain('<const T extends {');
      expect(out.ConstFn).not.toContain('LocalDto');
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
    'preserves symbol-only brands from allowlisted public subpaths (static and inline import) and strips them when not allowlisted',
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
        'type StaticUserId = string & IdBrand<"user">;',
        "type InlineUserId = string & import('shared-types/ids').IdBrand<'user'>;",
      ].join('\n');

      const allowed = compileAndPrintAll(source, ['StaticUserId', 'InlineUserId'], {
        allowedPackages: ['hono', 'shared-types'],
        virtualFiles,
      });
      expect(allowed.StaticUserId).toBe('string & import(\'shared-types/ids\').IdBrand<"user">');
      expect(allowed.InlineUserId).toBe('string & import(\'shared-types/ids\').IdBrand<"user">');

      const stripped = compileAndPrintAll(source, ['StaticUserId', 'InlineUserId'], {
        allowedPackages: ['hono'],
        virtualFiles,
      });
      expect(stripped.StaticUserId).toBe('string');
      expect(stripped.InlineUserId).toBe('string');
    },
    testTimeout,
  );

  it(
    'preserves typeof import(...) for value-side allowlisted exports and expands non-allowlisted type args',
    () => {
      const pkgDir = resolve(__dirname, 'node_modules/shared-values');
      const virtualFiles = {
        [resolve(pkgDir, 'package.json')]: JSON.stringify({
          name: 'shared-values',
          exports: { '.': { types: './index.d.ts' } },
        }),
        [resolve(pkgDir, 'index.d.ts')]: [
          'export declare class Service {',
          '  static version: number;',
          '  id: string;',
          '  constructor(id: string);',
          '}',
          'export declare class Box<T> {',
          '  value: T;',
          '}',
          'export declare function helper(x: number): string;',
        ].join('\n'),
      };
      const source = [
        "import type { Box, helper, Service } from 'shared-values';",
        'interface LocalInner { ok: true }',
        'type Instance = Service;',
        'type Ctor = typeof Service;',
        'type GenericInstance = Box<LocalInner>;',
        'type GenericCtor = typeof Box;',
        'type FnVal = typeof helper;',
        'type CtorArray = (typeof Service)[];',
      ].join('\n');

      const out = compileAndPrintAll(
        source,
        ['Instance', 'Ctor', 'GenericInstance', 'GenericCtor', 'FnVal', 'CtorArray'],
        { allowedPackages: ['hono', 'shared-values'], virtualFiles },
      );

      expect(out.Instance).toBe("import('shared-values').Service");
      expect(out.Ctor).toBe("typeof import('shared-values').Service");
      expect(out.GenericInstance).toContain("import('shared-values').Box<{");
      expect(out.GenericInstance).not.toContain('LocalInner');
      expect(out.GenericCtor).toBe("typeof import('shared-values').Box");
      expect(out.FnVal).toBe('(x: number) => string');
      expect(out.CtorArray).toContain("typeof import('shared-values').Service");
    },
    testTimeout,
  );

  it(
    'rejects unexpanded local references in fallback nodes while allowing in-scope and inferred type parameters',
    () => {
      const rejectedPrivate = buildAliasNode(
        [
          'interface PrivateMarker { tag: string }',
          'type Unexpanded = <T>(x: T) => T extends PrivateMarker ? 1 : 2;',
        ].join('\n'),
        'Unexpanded',
      );
      expect(rejectedPrivate.ok).toBe(false);
      if (!rejectedPrivate.ok) {
        expect(rejectedPrivate.message).toContain('Unsupported unexpanded');
      }

      const rejectedExported = buildAliasNode(
        [
          'export interface ExportedMarker { tag: string }',
          'type Unexpanded = <T>(x: T) => T extends ExportedMarker ? 1 : 2;',
        ].join('\n'),
        'Unexpanded',
      );
      expect(rejectedExported.ok).toBe(false);
      if (!rejectedExported.ok) {
        expect(rejectedExported.message).toContain('Unsupported unexpanded');
      }

      const out = compileAndPrintAll(
        [
          'type AllowedGeneric = <T>(x: T) => T extends Array<infer U> ? U : T;',
          'type DeferredMapped = <T>(x: T) => { [K in keyof T]: T[K] };',
          'type ScopedParamTypeQuery = <T>(x: T) => { [K in keyof T]: <U>(arg: U) => typeof arg };',
          'type GlobalThisTypeQuery = <T>(x: T) => { [K in keyof T]: typeof globalThis };',
          'type OptTupleStrict = [x?: number];',
          'type OptTupleExplicitUndef = [x?: number | undefined];',
          'type UnnamedOptStrict = [number?];',
          'type UnnamedOptExplicitUndef = [(number | undefined)?];',
        ].join('\n'),
        [
          'AllowedGeneric',
          'DeferredMapped',
          'ScopedParamTypeQuery',
          'GlobalThisTypeQuery',
          'OptTupleStrict',
          'OptTupleExplicitUndef',
          'UnnamedOptStrict',
          'UnnamedOptExplicitUndef',
        ],
      );
      const compact = (text: string): string => text.replace(/\s+/g, ' ').trim();
      expect(out.AllowedGeneric).toContain('infer U');
      expect(out.DeferredMapped).toContain('[K in keyof T]');
      expect(out.DeferredMapped).not.toBe('<T>(x: T) => {}');
      expect(out.ScopedParamTypeQuery).toContain('typeof arg');
      expect(out.GlobalThisTypeQuery).toContain('typeof globalThis');
      expect(compact(out.OptTupleStrict)).toBe('[ x?: number ]');
      expect(compact(out.OptTupleExplicitUndef)).toBe('[ x?: undefined | number ]');
      expect(compact(out.UnnamedOptStrict)).toBe('[ number? ]');
      expect(compact(out.UnnamedOptExplicitUndef)).toBe('[ (undefined | number)? ]');

      const rejectedMapped = buildAliasNode(
        [
          'interface PrivateMarker { tag: string }',
          'type UnexpandedMapped = <T>(x: T) => { [K in keyof T]: PrivateMarker };',
        ].join('\n'),
        'UnexpandedMapped',
      );
      expect(rejectedMapped.ok).toBe(false);

      const rejectedTypeQuery = buildAliasNode(
        [
          'class PrivateClass { x = 1; }',
          'type UnexpandedTypeQuery = <T>(x: T) => { [K in keyof T]: typeof PrivateClass };',
        ].join('\n'),
        'UnexpandedTypeQuery',
      );
      expect(rejectedTypeQuery.ok).toBe(false);
    },
    testTimeout,
  );
});
