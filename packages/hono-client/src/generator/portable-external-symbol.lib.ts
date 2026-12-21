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
  allowParameterized: boolean,
  context: ExternalSymbolContext,
  index: Map<TSSymbol, AllowedExportMatch>,
): void => {
  const { program, anchorNode, ts } = context;
  const anchorFileName = anchorNode.getSourceFile().fileName;
  const resolved = ts.resolveModuleName(
    specifier,
    anchorFileName,
    program.getCompilerOptions(),
    ts.sys,
  );
  const resolvedFileName = resolved.resolvedModule?.resolvedFileName;
  if (!resolvedFileName) return;
  const sourceFile = program.getSourceFile(resolvedFileName);
  if (!sourceFile) return;
  registerModuleExports(specifier, sourceFile, allowParameterized, context, index);
};

// Index verified public exports for both Hono public subpaths and user-allowlisted packages.
export const buildAllowedExportIndex = (
  allowedPackages: readonly string[],
  context: ExternalSymbolContext,
): ReadonlyMap<TSSymbol, AllowedExportMatch> => {
  const index = new Map<TSSymbol, AllowedExportMatch>();

  for (const pkg of allowedPackages) {
    if (isAllowedPackageSpecifier(pkg, DEFAULT_ALLOWED_EXTERNAL_PACKAGES)) continue;
    indexSpecifier(pkg, true, context, index);
  }

  for (const honoSpecifier of DEFAULT_HONO_PUBLIC_SPECIFIERS) {
    if (!isAllowedPackageSpecifier(honoSpecifier, allowedPackages)) continue;
    // Keep Hono's parameterized helper aliases (e.g. JSONParsed<T>, TypedResponse<...>) expanded.
    indexSpecifier(honoSpecifier, false, context, index);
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
