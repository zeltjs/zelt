import {
  DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
  DEFAULT_HONO_PUBLIC_SPECIFIERS,
  isAllowedPackageSpecifier,
} from './portable-import-policy.lib';

type TypeScriptModule = typeof import('typescript');
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSSymbol = import('typescript').Symbol;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;

export type ExternalSymbolContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly moduleResolutionHost?: import('typescript').ModuleResolutionHost;
};

export type AllowedExportMatch = {
  readonly specifier: string;
  readonly exportName: string;
  readonly allowParameterized: boolean;
};

export type AllowedExternalSymbolHit = {
  readonly match: AllowedExportMatch;
  readonly typeArguments: readonly TSType[];
};

type TypeWithArguments = TSType & {
  readonly typeArguments?: readonly TSType[];
};

type SpecifierReference = {
  readonly specifier: string;
  readonly containingFile: string;
};

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const registerModuleExports = (
  specifier: string,
  sourceFile: TSSourceFile,
  allowParameterized: boolean,
  context: ExternalSymbolContext,
  index: Map<TSSymbol, AllowedExportMatch>,
): void => {
  const { checker, ts } = context;
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return;
  for (const exported of checker.getExportsOfModule(moduleSymbol)) {
    const resolved = hasFlag(exported.flags, ts.SymbolFlags.Alias)
      ? checker.getAliasedSymbol(exported)
      : exported;
    if (!index.has(resolved)) {
      index.set(resolved, { specifier, exportName: exported.name, allowParameterized });
    }
  }
};

const indexSpecifier = (
  specifier: string,
  containingFile: string,
  allowParameterized: boolean,
  context: ExternalSymbolContext,
  index: Map<TSSymbol, AllowedExportMatch>,
): boolean => {
  const { program, ts } = context;
  const resolved = ts.resolveModuleName(
    specifier,
    containingFile,
    program.getCompilerOptions(),
    context.moduleResolutionHost ?? ts.sys,
  );
  const resolvedFileName = resolved.resolvedModule?.resolvedFileName;
  if (!resolvedFileName) return false;
  const sourceFile = program.getSourceFile(resolvedFileName);
  if (!sourceFile) return false;
  registerModuleExports(specifier, sourceFile, allowParameterized, context, index);
  return true;
};

const readStaticSpecifier = (stmt: TSNode, ts: TypeScriptModule): string | undefined => {
  if (
    (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
    stmt.moduleSpecifier &&
    ts.isStringLiteral(stmt.moduleSpecifier)
  ) {
    return stmt.moduleSpecifier.text;
  }
  return undefined;
};

// Discover public subpath specifiers (e.g. `shared-types/ids`, `hono/jwt`) actually imported in the program.
const collectImportedAllowedSpecifiers = (
  allowedPackages: readonly string[],
  context: ExternalSymbolContext,
): readonly SpecifierReference[] => {
  const { program, ts } = context;
  const seen = new Set<string>();
  const refs: SpecifierReference[] = [];

  for (const sf of program.getSourceFiles()) {
    if (program.isSourceFileDefaultLibrary(sf)) continue;
    for (const stmt of sf.statements) {
      const specifier = readStaticSpecifier(stmt, ts);
      if (!specifier || !isAllowedPackageSpecifier(specifier, allowedPackages)) continue;
      const key = `${sf.fileName}\0${specifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ specifier, containingFile: sf.fileName });
    }
  }
  return refs;
};

const isHonoSpecifier = (specifier: string): boolean =>
  isAllowedPackageSpecifier(specifier, DEFAULT_ALLOWED_EXTERNAL_PACKAGES);

const indexImportedAllowedSpecifiers = (
  allowedPackages: readonly string[],
  context: ExternalSymbolContext,
  index: Map<TSSymbol, AllowedExportMatch>,
): void => {
  const resolvedSpecifiers = new Set<string>();
  for (const ref of collectImportedAllowedSpecifiers(allowedPackages, context)) {
    if (resolvedSpecifiers.has(ref.specifier)) continue;
    const allowParameterized = !isHonoSpecifier(ref.specifier);
    if (indexSpecifier(ref.specifier, ref.containingFile, allowParameterized, context, index)) {
      resolvedSpecifiers.add(ref.specifier);
    }
  }
};

// Index verified public exports for allowlisted roots, imported public subpaths, and Hono public subpaths.
export const buildAllowedExportIndex = (
  allowedPackages: readonly string[],
  context: ExternalSymbolContext,
): ReadonlyMap<TSSymbol, AllowedExportMatch> => {
  const index = new Map<TSSymbol, AllowedExportMatch>();
  const anchorFile = context.anchorNode.getSourceFile().fileName;

  for (const pkg of allowedPackages) {
    if (!isHonoSpecifier(pkg)) indexSpecifier(pkg, anchorFile, true, context, index);
  }

  indexImportedAllowedSpecifiers(allowedPackages, context, index);

  for (const honoSpecifier of DEFAULT_HONO_PUBLIC_SPECIFIERS) {
    if (isAllowedPackageSpecifier(honoSpecifier, allowedPackages)) {
      // Keep Hono's parameterized helper aliases (e.g. JSONParsed<T>, TypedResponse<...>) expanded.
      indexSpecifier(honoSpecifier, anchorFile, false, context, index);
    }
  }

  return index;
};

const acceptMatch = (
  match: AllowedExportMatch | undefined,
  typeArguments: readonly TSType[],
): AllowedExternalSymbolHit | undefined => {
  if (!match) return undefined;
  if (!match.allowParameterized && typeArguments.length > 0) return undefined;
  return { match, typeArguments };
};

export const matchAllowedExternalSymbol = (
  type: TSType,
  exportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>,
): AllowedExternalSymbolHit | undefined => {
  if (exportIndex.size === 0) return undefined;
  if (type.aliasSymbol) {
    const aliasHit = acceptMatch(exportIndex.get(type.aliasSymbol), type.aliasTypeArguments ?? []);
    if (aliasHit) return aliasHit;
  }

  const symbol = type.getSymbol();
  if (!symbol) return undefined;
  const typeRef: TypeWithArguments = type;
  return acceptMatch(exportIndex.get(symbol), typeRef.typeArguments ?? []);
};
