import { packageFromPath } from '@zeltjs/decorator-metadata/inspect';
import type {
  Type,
  TypeAliasDeclaration,
  TypeChecker,
  TypeNode,
  TypeReferenceNode,
} from 'typescript';

type TSSymbol = import('typescript').Symbol;
type TS = typeof import('typescript');

type ResultVariants = {
  readonly success: Type;
  readonly failure: Type;
  readonly nullable: boolean;
};

type WrittenResult = {
  readonly reference: TypeReferenceNode;
  readonly legacy: boolean;
  readonly alias: string | undefined;
};

const isByethrow = (symbol: TSSymbol | undefined): boolean =>
  symbol?.declarations?.some(
    (decl) => packageFromPath(decl.getSourceFile().fileName)?.name === '@praha/byethrow',
  ) ?? false;

const isNullish = (type: Type, ts: TS): boolean =>
  (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;

const payloadFields = { Success: 'value', Failure: 'error' } satisfies Record<string, string>;

const readVariant = (variant: Type, checker: TypeChecker) => {
  const property = checker.getPropertyOfType(variant, 'type');
  if (!property || !isByethrow(property)) return undefined;
  const discriminator = checker.getTypeOfSymbol(property);
  if (!discriminator.isStringLiteral()) return undefined;
  const tag = discriminator.value;
  if (tag !== 'Success' && tag !== 'Failure') return undefined;
  const payload = checker.getPropertyOfType(variant, payloadFields[tag]);
  return payload && { tag, payload: checker.getTypeOfSymbol(payload) };
};

export const readResultVariants = (
  type: Type,
  checker: TypeChecker,
): ResultVariants | undefined => {
  const awaited = checker.getAwaitedType(type) ?? type;
  const concrete = checker.getNonNullableType(awaited);
  if (!concrete.isUnion() || concrete.types.length !== 2) return undefined;
  const variants = concrete.types.map((member) => readVariant(member, checker));
  const success = variants.find((member) => member?.tag === 'Success');
  const failure = variants.find((member) => member?.tag === 'Failure');
  return success && failure
    ? { success: success.payload, failure: failure.payload, nullable: concrete !== awaited }
    : undefined;
};

const readReferencedSymbol = (node: TypeReferenceNode, checker: TypeChecker, ts: TS) => {
  const symbol = checker.getSymbolAtLocation(node.typeName);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) !== 0
    ? checker.getAliasedSymbol(symbol)
    : symbol;
};

const nonNullishNodes = (node: import('typescript').UnionTypeNode, checker: TypeChecker, ts: TS) =>
  node.types.filter((type) => !isNullish(checker.getTypeFromTypeNode(type), ts));

type ResultAnnotationContext = {
  readonly checker: TypeChecker;
  readonly ts: TS;
  readonly seen: ReadonlySet<TypeAliasDeclaration>;
};

const readClosedAlias = (
  symbol: TSSymbol | undefined,
  context: ResultAnnotationContext,
): WrittenResult | undefined => {
  const { ts, seen } = context;
  const declaration = symbol?.declarations?.find(ts.isTypeAliasDeclaration);
  if (!declaration || declaration.typeParameters || seen.has(declaration)) return undefined;
  const written = readAnnotation(declaration.type, {
    ...context,
    seen: new Set([...seen, declaration]),
  });
  return written && { ...written, legacy: false, alias: declaration.name.text };
};

const unwrapResult = (
  node: TypeNode | undefined,
  context: ResultAnnotationContext,
): WrittenResult | undefined => {
  const written = readAnnotation(node, context);
  return written && { ...written, legacy: false };
};

const isNativePromise = (symbol: TSSymbol | undefined): boolean =>
  symbol?.getName() === 'Promise' &&
  (symbol.declarations?.some((decl) => decl.getSourceFile().hasNoDefaultLib) ?? false);

const readReference = (
  node: TypeReferenceNode,
  context: ResultAnnotationContext,
): WrittenResult | undefined => {
  const symbol = readReferencedSymbol(node, context.checker, context.ts);
  const name = symbol?.getName();
  if ((name === 'Result' || name === 'ResultAsync') && isByethrow(symbol)) {
    return { reference: node, legacy: name === 'Result', alias: undefined };
  }
  if (isNativePromise(symbol)) return unwrapResult(node.typeArguments?.[0], context);
  return readClosedAlias(symbol, context);
};

const readAnnotation = (
  node: TypeNode | undefined,
  context: ResultAnnotationContext,
): WrittenResult | undefined => {
  if (!node) return undefined;
  const { checker, ts } = context;
  if (ts.isParenthesizedTypeNode(node)) return readAnnotation(node.type, context);
  if (ts.isUnionTypeNode(node)) {
    const [first, ...rest] = nonNullishNodes(node, checker, ts);
    return rest.length === 0 ? unwrapResult(first, context) : undefined;
  }
  return ts.isTypeReferenceNode(node) ? readReference(node, context) : undefined;
};

export const readWrittenResult = (
  node: TypeNode | undefined,
  checker: TypeChecker,
  ts: TS,
): WrittenResult | undefined => readAnnotation(node, { checker, ts, seen: new Set() });
