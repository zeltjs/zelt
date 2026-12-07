import type {
  LinkedPropertyInfo,
  LinkedTypeInfo,
  OpaqueTypeInfo,
  OpaqueTypeReader,
  TypeArgument,
  TypeName,
} from './inspect.types';
import { checkFlag, extractLiteral, extractPrimitive, getPromisedType } from './type-extractor.lib';

type TypeScriptModule = typeof import('typescript');
type TSType = import('typescript').Type;
type TSUnionType = import('typescript').UnionType;
type TSTypeChecker = import('typescript').TypeChecker;
type TSSymbol = import('typescript').Symbol;
type TSDeclaration = import('typescript').Declaration;

// Only a generic type that instantiates itself with a new type argument at every level
// (`type Deep<T> = { next: Deep<T[]> }`) nests one declaration inside itself without end. Every
// other recursion returns to a type that is already expanded and becomes a reference.
const UNBOUNDED_NESTING = 64;

/**
 * What the types of one Program are identified by. A type and a symbol the checker handed out get
 * a number in the order they were met. An identity composed of others gets a number of its own, so
 * it stays short when a type argument repeats at every level.
 */
type Identities = {
  readonly numbers: Map<TSType | TSSymbol, number>;
  readonly composed: Map<string, string>;
  readonly ofType: Map<TSType, string>;
};

type Context = {
  readonly ts: TypeScriptModule;
  readonly checker: TSTypeChecker;
  readonly readOpaque: OpaqueTypeReader | undefined;
  readonly names: Map<TSType, TypeName | undefined>;
  readonly identities: Identities;
  /** The types whose identity is being composed, which a list of itself reaches again. */
  readonly identifying: Set<TSType>;
  /** How many times a list of itself was cut short while composing identities. */
  readonly cycles: { cut: number };
  /** The types being described as a type argument, which a list of itself reaches again. */
  readonly describing: Set<TSType>;
};

type Declared = {
  readonly symbol: TSSymbol;
  readonly typeArguments: readonly TSType[];
};

type NamedUnion = {
  /** The type that carries the alias: the union itself, or its part without null and undefined. */
  readonly holder: TSType;
  readonly declared: Declared;
};

type Scope = {
  readonly expanded: Set<TSType>;
  /** How many expansions of each declaration are in progress. */
  readonly nesting: Map<TSSymbol, number>;
  /**
   * The declarations that nested past the limit. Expanding one again would take every other
   * branch of it to the limit as well, while a type declared elsewhere is still read in full.
   */
  readonly unbounded: Set<TSSymbol>;
  /**
   * The types without a name that are being read inside the current definition. A recursive type
   * reaches a type it is made of again: a declared type on the way closes the cycle with a
   * reference, and a cycle of types without a name has nothing to refer to and no end.
   */
  readonly unnamed: Set<TSType>;
};

// The spelling is shown, never compared. A type argument that repeats at every level makes it
// grow exponentially, so it is truncated as the compiler truncates it in its own messages.
const spell = (type: TSType, ctx: Context): string =>
  ctx.checker.typeToString(type, undefined, ctx.ts.TypeFormatFlags.None);

const isNullish = (type: TSType, ctx: Context): boolean =>
  checkFlag(type.getFlags(), ctx.ts.TypeFlags.Null | ctx.ts.TypeFlags.Undefined);

const splitNullish = (
  type: TSUnionType,
  ctx: Context,
): { readonly members: readonly TSType[]; readonly nullish: readonly TSType[] } => ({
  members: type.types.filter((member) => !isNullish(member, ctx)),
  nullish: type.types.filter((member) => isNullish(member, ctx)),
});

const positionOf = (declaration: TSDeclaration): string => {
  const sourceFile = declaration.getSourceFile();
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(declaration.getStart());
  return `${sourceFile.fileName}:${line + 1}:${character + 1}`;
};

// A reference to a class or interface also carries an implicit `this` type argument, which is
// not part of the declared name.
const declaredTypeArguments = (type: TSType, ctx: Context): readonly TSType[] => {
  const objectFlags = (type as import('typescript').ObjectType).objectFlags;
  if (!checkFlag(objectFlags, ctx.ts.ObjectFlags.Reference)) return [];
  const reference = type as import('typescript').TypeReference;
  const declared = reference.target.typeParameters?.length ?? 0;
  return ctx.checker.getTypeArguments(reference).slice(0, declared);
};

const declaredOf = (type: TSType, ctx: Context): Declared | undefined => {
  if (type.aliasSymbol) {
    return { symbol: type.aliasSymbol, typeArguments: type.aliasTypeArguments ?? [] };
  }
  const symbol = type.getSymbol();
  const declared = ctx.ts.SymbolFlags.Class | ctx.ts.SymbolFlags.Interface;
  if (!symbol || !checkFlag(symbol.flags, declared)) return undefined;
  return { symbol, typeArguments: declaredTypeArguments(type, ctx) };
};

// `boolean` is the union `true | false`, which is one member here.
const countMembers = (types: readonly TSType[], ctx: Context): number => {
  const booleans = types.filter((type) =>
    checkFlag(type.getFlags(), ctx.ts.TypeFlags.BooleanLiteral),
  );
  return types.length - booleans.length + (booleans.length > 0 ? 1 : 0);
};

// `X | undefined` keeps no alias when `X` already holds null: the non-nullable part drops the
// null that belongs to `X`, and no public API removes undefined alone. The checker records the
// unions a union was written from in `origin`, which is where `X` is still found.
const writtenUnionOf = (type: TSUnionType, ctx: Context): TSUnionType | undefined => {
  const { origin } = type as TSUnionType & { readonly origin?: TSType };
  if (!origin?.isUnion()) return undefined;
  const [written, ...rest] = splitNullish(origin, ctx).members;
  return written?.isUnion() && rest.length === 0 ? written : undefined;
};

// An alias names a union only when what is left of it without null and undefined is still a
// union: `type Users = User[]` in `Users | null` names an array. The alias of `X` survives on the
// non-nullable part of `X | null`, which is where an optional property, a nullable return and a
// type argument all leave it.
function namedUnionOf(type: TSUnionType, ctx: Context): NamedUnion | undefined {
  if (countMembers(splitNullish(type, ctx).members, ctx) < 2) return undefined;
  const nonNullable = ctx.checker.getNonNullableType(type);
  const holder = [nonNullable, type].find((candidate) => candidate.aliasSymbol !== undefined);
  const declared = holder && declaredOf(holder, ctx);
  if (holder && declared) return { holder, declared };
  const written = writtenUnionOf(type, ctx);
  return written && namedUnionOf(written, ctx);
}

const elementOf = (type: TSType, ctx: Context): TSType | undefined =>
  ctx.checker.isArrayType(type)
    ? (type as import('typescript').TypeReference).typeArguments?.[0]
    : undefined;

// A type declared where a type parameter is in scope is one declaration for every instantiation
// of that scope, and neither an alias nor a reference exposes the outer type argument.
const isDeclaredInGenericScope = (declaration: TSDeclaration, ctx: Context): boolean => {
  const { ts } = ctx;
  for (let node = declaration.parent; ts.isSourceFile(node) === false; node = node.parent) {
    const scope = ts.isFunctionLike(node) || ts.isClassLike(node) ? node : undefined;
    if ((scope?.typeParameters?.length ?? 0) > 0) return true;
  }
  return false;
};

// The checker hands out one object for one symbol, and one for a type that is not built from
// others: a primitive, a literal, a type parameter, an unnamed object type. The number of that
// object tells two of them apart without describing them.
const numberOf = (key: TSType | TSSymbol, ctx: Context): string => {
  const { numbers } = ctx.identities;
  const known = numbers.get(key);
  if (known !== undefined) return `#${known}`;
  const next = numbers.size;
  numbers.set(key, next);
  return `#${next}`;
};

const intern = (description: string, ctx: Context): string => {
  const { composed } = ctx.identities;
  const known = composed.get(description);
  if (known !== undefined) return known;
  const identity = `&${composed.size}`;
  composed.set(description, identity);
  return identity;
};

const sortedIdentities = (types: readonly TSType[], ctx: Context): string =>
  types
    .map((type) => identityOf(type, ctx))
    .sort()
    .join(' | ');

// A declared type is its declaration and its type arguments. Inside a generic scope that leaves
// out the outer type argument, and there the checker's object for the instantiation stands in.
const declaredIdentity = (type: TSType, declared: Declared, ctx: Context): string => {
  const typeArguments = declared.typeArguments.map((argument) => identityOf(argument, ctx));
  const base = `${numberOf(declared.symbol, ctx)}<${typeArguments.join(', ')}>`;
  const declaration = declared.symbol.declarations?.[0];
  return declaration && isDeclaredInGenericScope(declaration, ctx)
    ? `${base}@${numberOf(type, ctx)}`
    : base;
};

const unionIdentity = (type: TSUnionType, ctx: Context): string => {
  const named = namedUnionOf(type, ctx);
  if (!named) return sortedIdentities(type.types, ctx);
  if (named.holder === type) return declaredIdentity(type, named.declared, ctx);
  return [named.holder, ...splitNullish(type, ctx).nullish]
    .map((part) => identityOf(part, ctx))
    .join(' | ');
};

const composedIdentity = (type: TSType, ctx: Context): string => {
  if (type.isUnion()) return unionIdentity(type, ctx);
  const element = elementOf(type, ctx);
  if (element) return `${numberOf(type.symbol, ctx)}<${identityOf(element, ctx)}>`;
  const declared = declaredOf(type, ctx);
  return declared ? declaredIdentity(type, declared, ctx) : numberOf(type, ctx);
};

// Two types get the same identity exactly when they are the same declaration with the same type
// arguments. The identity is compared and never shown: its numbers follow the order in which the
// types were met, and it names type arguments, never the properties of a type.
function identityOf(type: TSType, ctx: Context): string {
  const known = ctx.identities.ofType.get(type);
  if (known !== undefined) return known;
  // Only a list of itself (`type Matrix = Matrix[]`) is a type argument of itself.
  if (ctx.identifying.has(type)) {
    ctx.cycles.cut += 1;
    return numberOf(type, ctx);
  }
  const cut = ctx.cycles.cut;
  ctx.identifying.add(type);
  const identity = intern(composedIdentity(type, ctx), ctx);
  ctx.identifying.delete(type);
  // A cycle cut short depends on the type it was entered from, so that identity is composed anew.
  if (ctx.cycles.cut === cut) ctx.identities.ofType.set(type, identity);
  return identity;
}

const typeNameOf = (holder: TSType, declared: Declared, ctx: Context): TypeName | undefined => {
  if (ctx.names.has(holder)) return ctx.names.get(holder);
  const declaration = declared.symbol.declarations?.[0];
  const name: TypeName | undefined = declaration && {
    name: declared.symbol.getName(),
    identity: identityOf(holder, ctx),
    declaration: positionOf(declaration),
    text: spell(holder, ctx),
    typeArguments: declared.typeArguments.map((argument) => argumentOf(argument, ctx)),
  };
  ctx.names.set(holder, name);
  return name;
};

const referenceTo = (
  holder: TSType,
  declared: Declared,
  ctx: Context,
): TypeArgument | undefined => {
  const name = typeNameOf(holder, declared, ctx);
  return name && { kind: 'reference', name, text: name.text };
};

const isValue = (type: TSType, ts: TypeScriptModule): boolean =>
  (extractPrimitive(type.getFlags(), ts) ?? extractLiteral(type, type.getFlags(), ts)) !==
  undefined;

// A primitive, a literal and a type parameter are what they are: a caller's mark makes a type an
// intersection, which none of them is. Leaving them out keeps `number` and the `number` of
// `number | null` read alike.
const opaqueOf = (type: TSType, ctx: Context): OpaqueTypeInfo | undefined => {
  const { ts } = ctx;
  if (isValue(type, ts) || checkFlag(type.getFlags(), ts.TypeFlags.TypeParameter)) return undefined;
  const claim = ctx.readOpaque?.(type);
  return claim && { kind: 'opaque', ...claim };
};

// `boolean` and a union of literals spread an intersection over their members, so a type the
// caller claims may be a union. It is asked for apart from the null and undefined beside it.
const opaqueUnionOf = (type: TSUnionType, ctx: Context): OpaqueTypeInfo | undefined =>
  opaqueOf(ctx.checker.getNonNullableType(type), ctx);

const unionArgument = (type: TSUnionType, text: string, ctx: Context): TypeArgument => {
  const opaque = opaqueUnionOf(type, ctx);
  if (opaque) {
    const { nullish } = splitNullish(type, ctx);
    if (nullish.length === 0) return { ...opaque, text };
    const types = [{ ...opaque, text }, ...nullish.map((member) => argumentOf(member, ctx))];
    return { kind: 'union', types, text };
  }
  const named = namedUnionOf(type, ctx);
  const reference = named && referenceTo(named.holder, named.declared, ctx);
  if (!reference) {
    return { kind: 'union', types: type.types.map((member) => argumentOf(member, ctx)), text };
  }
  const { nullish } = splitNullish(type, ctx);
  if (nullish.length === 0) return reference;
  const types = [reference, ...nullish.map((member) => argumentOf(member, ctx))];
  return { kind: 'union', types, text };
};

const arrayArgument = (type: TSType, element: TSType, text: string, ctx: Context): TypeArgument => {
  if (ctx.describing.has(type)) return { kind: 'other', text };
  ctx.describing.add(type);
  const items = argumentOf(element, ctx);
  ctx.describing.delete(type);
  return { kind: 'array', items, text };
};

const declaredArgument = (type: TSType, text: string, ctx: Context): TypeArgument => {
  const element = elementOf(type, ctx);
  if (element) return arrayArgument(type, element, text, ctx);
  const declared = getPromisedType(type) ? undefined : declaredOf(type, ctx);
  return (declared && referenceTo(type, declared, ctx)) ?? { kind: 'other', text };
};

function argumentOf(type: TSType, ctx: Context): TypeArgument {
  const text = spell(type, ctx);
  const flags = type.getFlags();
  const value = extractPrimitive(flags, ctx.ts) ?? extractLiteral(type, flags, ctx.ts);
  if (value) return { ...value, text };
  if (checkFlag(flags, ctx.ts.TypeFlags.TypeParameter)) return { kind: 'typeParameter', text };
  if (type.isUnion()) return unionArgument(type, text, ctx);
  const opaque = opaqueOf(type, ctx);
  return opaque ? { ...opaque, text } : declaredArgument(type, text, ctx);
}

const defineOnce = (
  holder: TSType,
  symbol: TSSymbol,
  name: TypeName,
  scope: Scope,
  define: (inside: Scope) => LinkedTypeInfo,
): LinkedTypeInfo => {
  if (scope.expanded.has(holder)) return { kind: 'reference', name };
  const nesting = scope.nesting.get(symbol) ?? 0;
  if (nesting >= UNBOUNDED_NESTING) scope.unbounded.add(symbol);
  if (scope.unbounded.has(symbol)) return { kind: 'unbounded', text: name.text };
  scope.expanded.add(holder);
  scope.nesting.set(symbol, nesting + 1);
  // A type without a name that is met again inside the definition is reached through it, and a
  // second visit to the definition becomes a reference.
  const definition = define({ ...scope, unnamed: new Set() });
  scope.nesting.set(symbol, nesting);
  return definition;
};

const readUnnamed = (
  type: TSType,
  scope: Scope,
  ctx: Context,
  read: () => LinkedTypeInfo,
): LinkedTypeInfo => {
  if (scope.unnamed.has(type)) return { kind: 'unbounded', text: spell(type, ctx) };
  scope.unnamed.add(type);
  const info = read();
  scope.unnamed.delete(type);
  return info;
};

const isAccessor = (prop: TSSymbol, ts: TypeScriptModule): boolean =>
  (prop.declarations ?? []).some(
    (declaration) =>
      ts.isGetAccessor(declaration) ||
      ts.isSetAccessor(declaration) ||
      ts.isAutoAccessorPropertyDeclaration(declaration),
  );

const extractProperty = (prop: TSSymbol, scope: Scope, ctx: Context): LinkedPropertyInfo => {
  const type = ctx.checker.getTypeOfSymbol(prop);
  return {
    name: prop.getName(),
    type: extract(type, scope, ctx),
    optional: checkFlag(prop.flags, ctx.ts.SymbolFlags.Optional),
    accessor: isAccessor(prop, ctx.ts),
  };
};

const extractObject = (type: TSType, scope: Scope, ctx: Context): LinkedTypeInfo => {
  const props = type.getProperties();
  if (props.length === 0) return { kind: 'unknown' };
  const declared = declaredOf(type, ctx);
  const name = declared && typeNameOf(type, declared, ctx);
  const define = (inside: Scope): LinkedTypeInfo => ({
    kind: 'object',
    properties: props.map((prop) => extractProperty(prop, inside, ctx)),
    ...(name ? { name } : {}),
  });
  return declared && name
    ? defineOnce(type, declared.symbol, name, scope, define)
    : readUnnamed(type, scope, ctx, () => define(scope));
};

const extractUnion = (type: TSUnionType, scope: Scope, ctx: Context): LinkedTypeInfo => {
  const { members, nullish } = splitNullish(type, ctx);
  const opaque = opaqueUnionOf(type, ctx);
  if (opaque) {
    if (nullish.length === 0) return opaque;
    return { kind: 'union', types: [opaque, ...nullish.map((m) => extract(m, scope, ctx))] };
  }
  const named = namedUnionOf(type, ctx);
  const name = named && typeNameOf(named.holder, named.declared, ctx);
  if (!named || !name) {
    return readUnnamed(type, scope, ctx, () => ({
      kind: 'union',
      types: type.types.map((member) => extract(member, scope, ctx)),
    }));
  }
  const define = (inside: Scope): LinkedTypeInfo => ({
    kind: 'union',
    types: members.map((member) => extract(member, inside, ctx)),
    name,
  });
  // A union of values has nothing to define, so it is spelled out wherever it appears.
  const union = members.every((member) => isValue(member, ctx.ts))
    ? define(scope)
    : defineOnce(named.holder, named.declared.symbol, name, scope, define);
  if (nullish.length === 0) return union;
  const types = [union, ...nullish.map((member) => extract(member, scope, ctx))];
  return { kind: 'union', types };
};

const extractWrapper = (type: TSType, scope: Scope, ctx: Context): LinkedTypeInfo | undefined => {
  const element = elementOf(type, ctx);
  const wrapped = element ?? getPromisedType(type);
  if (!wrapped) return undefined;
  return readUnnamed(type, scope, ctx, () => {
    const inner = extract(wrapped, scope, ctx);
    return element ? { kind: 'array', items: inner } : { kind: 'promise', inner };
  });
};

function extract(type: TSType, scope: Scope, ctx: Context): LinkedTypeInfo {
  const flags = type.getFlags();
  const value = extractPrimitive(flags, ctx.ts) ?? extractLiteral(type, flags, ctx.ts);
  if (value) return value;
  if (checkFlag(flags, ctx.ts.TypeFlags.TypeParameter)) {
    return { kind: 'typeParameter', name: type.symbol.getName() };
  }
  if (type.isUnion()) return extractUnion(type, scope, ctx);
  return opaqueOf(type, ctx) ?? extractWrapper(type, scope, ctx) ?? extractObject(type, scope, ctx);
}

export type LinkedTypeReader = {
  /** Each call is one extraction: a declared type is expanded at its first occurrence in it. */
  readonly extractType: (type: TSType) => LinkedTypeInfo;
};

export type LinkedTypeExtractor = LinkedTypeReader & {
  /**
   * A reader that keeps the types `readOpaque` claims opaque. It numbers types as the extractor
   * does, so its identities compare with those of every other reader of the extractor.
   */
  readonly reading: (readOpaque: OpaqueTypeReader) => LinkedTypeReader;
};

export const createLinkedTypeExtractor = (
  ts: TypeScriptModule,
  checker: TSTypeChecker,
): LinkedTypeExtractor => {
  const identities: Identities = { numbers: new Map(), composed: new Map(), ofType: new Map() };
  const newScope = (): Scope => ({
    expanded: new Set(),
    nesting: new Map(),
    unbounded: new Set(),
    unnamed: new Set(),
  });
  const reader = (readOpaque: OpaqueTypeReader | undefined): LinkedTypeReader => {
    const ctx: Context = {
      ts,
      checker,
      readOpaque,
      names: new Map(),
      identities,
      identifying: new Set(),
      cycles: { cut: 0 },
      describing: new Set(),
    };
    return { extractType: (type) => extract(type, newScope(), ctx) };
  };
  return { ...reader(undefined), reading: reader };
};
