import {
  DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
  isAllowedPackageSpecifier,
  resolveAllowedModuleSpecifier,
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
      index.set(resolved, { specifier, exportName: exported.name });
    }
  }
};

// Index exported symbols of user-allowlisted packages so re-exports and workspace paths resolve accurately.
export const buildUserExportIndex = (
  allowedPackages: readonly string[],
  context: ExternalSymbolContext,
): ReadonlyMap<TSSymbol, AllowedExportMatch> => {
  const index = new Map<TSSymbol, AllowedExportMatch>();
  const { program, anchorNode, ts } = context;
  const anchorFileName = anchorNode.getSourceFile().fileName;
  const compilerOptions = program.getCompilerOptions();

  for (const pkg of allowedPackages) {
    if (isAllowedPackageSpecifier(pkg, DEFAULT_ALLOWED_EXTERNAL_PACKAGES)) continue;
    const resolved = ts.resolveModuleName(pkg, anchorFileName, compilerOptions, ts.sys);
    const resolvedFileName = resolved.resolvedModule?.resolvedFileName;
    if (!resolvedFileName) continue;
    const sourceFile = program.getSourceFile(resolvedFileName);
    if (!sourceFile) continue;
    registerModuleExports(pkg, sourceFile, context, index);
  }

  return index;
};

const isExportedFromSourceFile = (
  symbol: TSSymbol,
  sourceFile: TSSourceFile,
  checker: TSTypeChecker,
  ts: TypeScriptModule,
): boolean => {
  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
  if (!moduleSymbol) return false;
  return checker.getExportsOfModule(moduleSymbol).some((exported) => {
    const resolved = hasFlag(exported.flags, ts.SymbolFlags.Alias)
      ? checker.getAliasedSymbol(exported)
      : exported;
    return exported === symbol || resolved === symbol || exported.name === symbol.name;
  });
};

const matchAliasExport = (
  type: TSType,
  userExportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>,
): AllowedExternalSymbolHit | undefined => {
  if (!type.aliasSymbol) return undefined;
  const match = userExportIndex.get(type.aliasSymbol);
  if (!match) return undefined;
  return { match, typeArguments: type.aliasTypeArguments ?? [] };
};

const matchUserAllowedSymbol = (
  type: TSType,
  userExportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>,
): AllowedExternalSymbolHit | undefined => {
  if (userExportIndex.size === 0) return undefined;
  const aliasHit = matchAliasExport(type, userExportIndex);
  if (aliasHit) return aliasHit;

  const symbol = type.getSymbol();
  const match = symbol ? userExportIndex.get(symbol) : undefined;
  if (!match) return undefined;
  const typeRef: TypeWithArguments = type;
  return { match, typeArguments: typeRef.typeArguments ?? [] };
};

// Keep hono's parameterized helper aliases (e.g. JSONParsed<T>, TypedResponse<...>) expanded.
const selectNonParameterizedSymbol = (type: TSType): TSSymbol | undefined => {
  if (type.aliasSymbol) {
    return type.aliasTypeArguments?.length ? undefined : type.aliasSymbol;
  }
  const typeRef: TypeWithArguments = type;
  if (typeRef.typeArguments?.length) return undefined;
  return type.getSymbol();
};

const matchHonoAllowedSymbol = (
  type: TSType,
  context: ExternalSymbolContext,
): AllowedExternalSymbolHit | undefined => {
  const candidate = selectNonParameterizedSymbol(type);
  const declaration = candidate?.declarations?.[0];
  if (!candidate || !declaration) return undefined;

  const sourceFile = declaration.getSourceFile();
  const specifier = resolveAllowedModuleSpecifier(
    sourceFile.fileName,
    DEFAULT_ALLOWED_EXTERNAL_PACKAGES,
  );
  if (!specifier) return undefined;
  if (!isExportedFromSourceFile(candidate, sourceFile, context.checker, context.ts)) {
    return undefined;
  }
  return { match: { specifier, exportName: candidate.name }, typeArguments: [] };
};

export const matchAllowedExternalSymbol = (
  type: TSType,
  userExportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>,
  context: ExternalSymbolContext,
): AllowedExternalSymbolHit | undefined =>
  matchUserAllowedSymbol(type, userExportIndex) ?? matchHonoAllowedSymbol(type, context);
