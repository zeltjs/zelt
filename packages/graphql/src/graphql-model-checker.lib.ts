type TS = typeof import('typescript');
type Type = import('typescript').Type;
type Checker = import('typescript').TypeChecker;
type Program = import('typescript').Program;

export type ModelTypeReader = {
  readonly checker: Checker;
  readonly ts: TS;
  readonly program: Program;
};

export const MAX_GENERIC_EXPANSION_DEPTH = 64;

export const isDefaultLibDeclaration = (
  declaration: import('typescript').Declaration,
  program: Program,
): boolean => {
  const sourceFile = declaration.getSourceFile();
  return program.isSourceFileDefaultLibrary(sourceFile) || sourceFile.hasNoDefaultLib;
};

export const isDefaultLibSymbol = (
  symbol: import('typescript').Symbol | undefined,
  program: Program,
): boolean =>
  Boolean(
    symbol?.declarations?.some((declaration) => isDefaultLibDeclaration(declaration, program)),
  );

export const isLibSymbol = (
  symbol: import('typescript').Symbol | undefined,
  name: string,
  program: Program,
): boolean => symbol?.name === name && isDefaultLibSymbol(symbol, program);

export const unwrapAliasSymbol = (
  symbol: import('typescript').Symbol,
  { ts, checker }: ModelTypeReader,
): import('typescript').Symbol =>
  (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;

export const typeText = (type: Type, reader: ModelTypeReader): string =>
  reader.checker.typeToString(type);

export const awaited = (type: Type, reader: ModelTypeReader): Type =>
  reader.checker.getAwaitedType(type) ?? type;

export const isPromiseLike = (type: Type, reader: ModelTypeReader): boolean =>
  awaited(type, reader) !== type;

export const withoutNullish = (
  type: Type,
  reader: ModelTypeReader,
): { readonly type: Type; readonly nullable: boolean; readonly undefinable: boolean } => {
  if (!type.isUnion()) return { type, nullable: false, undefinable: false };
  return {
    type: reader.checker.getNonNullableType(type),
    nullable: type.types.some((member) => Boolean(member.flags & reader.ts.TypeFlags.Null)),
    undefinable: type.types.some((member) => Boolean(member.flags & reader.ts.TypeFlags.Undefined)),
  };
};

export const arrayElement = (type: Type, reader: ModelTypeReader): Type | undefined =>
  reader.checker.isArrayType(type)
    ? reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number)
    : undefined;

const parameterTypes = (type: Type, reader: ModelTypeReader): readonly Type[] => {
  const [signature] = type.getCallSignatures();
  return (signature?.getParameters() ?? []).map((parameter) =>
    reader.checker.getTypeOfSymbol(parameter),
  );
};

export const mapEntry = (
  type: Type,
  reader: ModelTypeReader,
): readonly [Type, Type] | undefined => {
  const symbol = type.getSymbol();
  if (
    !isLibSymbol(symbol, 'Map', reader.program) &&
    !isLibSymbol(symbol, 'ReadonlyMap', reader.program)
  )
    return undefined;
  const forEach = reader.checker.getPropertyOfType(type, 'forEach');
  const [callback] = forEach ? parameterTypes(reader.checker.getTypeOfSymbol(forEach), reader) : [];
  const [value, key] = callback ? parameterTypes(callback, reader) : [];
  return key && value ? [key, value] : undefined;
};
