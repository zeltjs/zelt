type TS = typeof import('typescript');
type Type = import('typescript').Type;
type Checker = import('typescript').TypeChecker;

export type ModelTypeReader = { readonly checker: Checker; readonly ts: TS };

const LIB_FILE = /[\\/]typescript[\\/]lib[\\/]lib\..*\.d\.ts$/;

const isLibDeclared = (symbol: import('typescript').Symbol): boolean =>
  Boolean(symbol.declarations?.some((d) => LIB_FILE.test(d.getSourceFile().fileName)));

export const isLibSymbol = (
  symbol: import('typescript').Symbol | undefined,
  name: string,
): boolean => symbol?.name === name && isLibDeclared(symbol);

const ANONYMOUS_SYMBOLS = new Set(['__type', '__object']);

export const userName = (symbol: import('typescript').Symbol | undefined): string | undefined =>
  symbol && !ANONYMOUS_SYMBOLS.has(symbol.name) && !isLibDeclared(symbol) ? symbol.name : undefined;

/**
 * The name the user declared for a type: its alias, else its interface, class or enum.
 * Names from the TypeScript lib (`Array`, `Pick`, `Omit`, `Readonly`) and anonymous symbols
 * are not declarations of the user's type.
 */
export const declaredName = (type: Type): string | undefined =>
  userName(type.aliasSymbol) ?? userName(type.getSymbol());

/** The symbol of a built-in lib type such as `Date` or `Map`. */
export const builtInName = (type: Type): string | undefined => {
  const symbol = type.getSymbol();
  return symbol && !ANONYMOUS_SYMBOLS.has(symbol.name) && isLibDeclared(symbol)
    ? symbol.name
    : undefined;
};

export const typeText = (type: Type, reader: ModelTypeReader): string =>
  reader.checker.typeToString(type);

export const awaited = (type: Type, reader: ModelTypeReader): Type =>
  reader.checker.getAwaitedType(type) ?? type;

export const isPromiseLike = (type: Type, reader: ModelTypeReader): boolean =>
  awaited(type, reader) !== type;

/** Splits `T | null | undefined` into `T` and whether `null` / `undefined` were present. */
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

/**
 * Returns `[key, value]` of a TypeScript `Map` / `ReadonlyMap`; look-alike types are rejected.
 * The entry types are read from `forEach`'s callback because it exposes `V` and `K` unchanged.
 */
export const mapEntry = (
  type: Type,
  reader: ModelTypeReader,
): readonly [Type, Type] | undefined => {
  const symbol = type.getSymbol();
  if (!isLibSymbol(symbol, 'Map') && !isLibSymbol(symbol, 'ReadonlyMap')) return undefined;
  const forEach = reader.checker.getPropertyOfType(type, 'forEach');
  const [callback] = forEach ? parameterTypes(reader.checker.getTypeOfSymbol(forEach), reader) : [];
  const [value, key] = callback ? parameterTypes(callback, reader) : [];
  return key && value ? [key, value] : undefined;
};

/**
 * A member is exposed when it is public data: a property or a getter.
 * Methods, setter-only accessors, symbol-keyed members and members hidden by `private`,
 * `protected` or `#` are behavior or internals, not fields.
 */
export const isOutputMember = (
  member: import('typescript').Symbol,
  { ts }: ModelTypeReader,
): boolean => {
  if (member.name.startsWith('__@')) return false;
  if (!(member.flags & (ts.SymbolFlags.Property | ts.SymbolFlags.GetAccessor))) return false;
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  return !member.declarations?.some((declaration) => {
    const name = ts.getNameOfDeclaration(declaration);
    return (
      Boolean(ts.getCombinedModifierFlags(declaration) & hidden) ||
      (name !== undefined && ts.isPrivateIdentifier(name))
    );
  });
};

export const memberAnnotation = (
  symbol: import('typescript').Symbol,
  { ts }: ModelTypeReader,
): import('typescript').TypeNode | undefined => {
  const node = symbol.declarations?.[0];
  if (!node) return undefined;
  return ts.isPropertySignature(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isParameter(node)
    ? node.type
    : undefined;
};
