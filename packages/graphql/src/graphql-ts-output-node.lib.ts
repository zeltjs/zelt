import { isDefaultLibDeclaration, isDefaultLibSymbol } from './graphql-model-checker.lib';
import type { DeclaredGraphqlName, TsOutputReader } from './graphql-ts-name.lib';
import { readDeclaredGraphqlName } from './graphql-ts-name.lib';

type TSType = import('typescript').Type;
type TSTypeNode = import('typescript').TypeNode;
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;

export const isNullishFlag = (flags: number, ts: TsOutputReader['ts']): boolean =>
  (flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;

const isDefaultLibNamedRef = (
  node: import('typescript').TypeReferenceNode,
  names: ReadonlySet<string>,
  reader: TsOutputReader,
): boolean => {
  const sym = reader.checker.getSymbolAtLocation(node.typeName);
  return sym !== undefined && names.has(sym.getName()) && isDefaultLibSymbol(sym, reader.program);
};

const PROMISE_NAMES = new Set(['Promise']);
const ARRAY_NAMES = new Set(['Array', 'ReadonlyArray']);

export const unwrapPromiseTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  if (!typeNode) return undefined;
  if (reader.ts.isParenthesizedTypeNode(typeNode)) {
    return unwrapPromiseTypeNode(typeNode.type, reader);
  }
  if (!reader.ts.isTypeReferenceNode(typeNode)) return typeNode;
  return isDefaultLibNamedRef(typeNode, PROMISE_NAMES, reader)
    ? typeNode.typeArguments?.[0]
    : typeNode;
};

const unwrapTransparentTypeNode = (
  typeNode: TSTypeNode,
  ts: TsOutputReader['ts'],
): TSTypeNode | undefined =>
  ts.isParenthesizedTypeNode(typeNode) || ts.isTypeOperatorNode(typeNode)
    ? typeNode.type
    : undefined;

export const unwrapArrayTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): TSTypeNode | undefined => {
  if (!typeNode) return undefined;
  const unwrapped = unwrapTransparentTypeNode(typeNode, reader.ts);
  if (unwrapped) return unwrapArrayTypeNode(unwrapped, reader);
  if (reader.ts.isArrayTypeNode(typeNode)) return typeNode.elementType;
  if (!reader.ts.isTypeReferenceNode(typeNode)) return undefined;
  return isDefaultLibNamedRef(typeNode, ARRAY_NAMES, reader)
    ? typeNode.typeArguments?.[0]
    : undefined;
};

type OutputTypeNode = {
  readonly node: TSTypeNode | undefined;
  readonly outerAlias?: DeclaredGraphqlName;
};

export const matchingOutputTypeNode = (
  node: TSTypeNode | undefined,
  type: TSType,
  { checker }: TsOutputReader,
): TSTypeNode | undefined =>
  node &&
  checker.getNonNullableType(checker.getTypeFromTypeNode(node)) === checker.getNonNullableType(type)
    ? node
    : undefined;

const unwrapNonNullUnionNode = (
  typeNode: import('typescript').UnionTypeNode,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): OutputTypeNode => {
  const kept = typeNode.types.filter(
    (branch) => !isNullishFlag(reader.checker.getTypeFromTypeNode(branch).flags, reader.ts),
  );
  return kept.length === 1 && kept[0]
    ? unwrapNonNullTypeNode(kept[0], reader, seen)
    : { node: typeNode };
};

const readUserAlias = (
  typeNode: import('typescript').TypeReferenceNode,
  { checker, program, ts }: TsOutputReader,
): TSTypeAliasDeclaration | undefined => {
  const raw = checker.getSymbolAtLocation(typeNode.typeName);
  if (!raw) return undefined;
  const symbol = (raw.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(raw) : raw;
  const decl = symbol.declarations?.[0];
  return decl && ts.isTypeAliasDeclaration(decl) && !isDefaultLibDeclaration(decl, program)
    ? decl
    : undefined;
};

const unwrapNullableTypeArgument = (
  node: import('typescript').TypeReferenceNode,
  nonNull: TSType,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): OutputTypeNode => {
  const { checker } = reader;
  const argument = node.typeArguments?.find(
    (arg) => checker.getNonNullableType(checker.getTypeFromTypeNode(arg)) === nonNull,
  );
  return argument ? unwrapNonNullTypeNode(argument, reader, seen) : { node };
};

const unwrapNullableRefNode = (
  typeNode: import('typescript').TypeReferenceNode,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration>,
): OutputTypeNode => {
  const { checker } = reader;
  const resolved = checker.getTypeFromTypeNode(typeNode);
  const nonNull = checker.getNonNullableType(resolved);
  if (resolved === nonNull) return { node: typeNode };
  const decl = readUserAlias(typeNode, reader);
  if (!decl || seen.has(decl)) return { node: typeNode };
  if (decl.typeParameters) return unwrapNullableTypeArgument(typeNode, nonNull, reader, seen);
  const inner = unwrapNonNullTypeNode(decl.type, reader, new Set([...seen, decl]));
  const outerAlias = inner.outerAlias ?? readDeclaredGraphqlName(resolved, typeNode, reader);
  return outerAlias ? { node: inner.node, outerAlias } : inner;
};

const unwrapNonNullTypeNode = (
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  seen: ReadonlySet<TSTypeAliasDeclaration> = new Set(),
): OutputTypeNode => {
  if (!typeNode) return { node: undefined };
  if (reader.ts.isParenthesizedTypeNode(typeNode)) {
    return unwrapNonNullTypeNode(typeNode.type, reader, seen);
  }
  if (reader.ts.isUnionTypeNode(typeNode)) {
    return unwrapNonNullUnionNode(typeNode, reader, seen);
  }
  return reader.ts.isTypeReferenceNode(typeNode)
    ? unwrapNullableRefNode(typeNode, reader, seen)
    : { node: typeNode };
};

const readInferredNullableAlias = (
  nullableType: TSType | undefined,
  reader: TsOutputReader,
): DeclaredGraphqlName | undefined => {
  if (!nullableType) return undefined;
  const [decl] = nullableType.aliasSymbol?.declarations ?? [];
  if (!decl || !reader.ts.isTypeAliasDeclaration(decl) || decl.typeParameters) return undefined;
  return readDeclaredGraphqlName(nullableType, undefined, reader);
};

export const readOutputTypeNode = (
  typeNode: TSTypeNode | undefined,
  nullableType: TSType | undefined,
  reader: TsOutputReader,
): OutputTypeNode => {
  if (typeNode) return unwrapNonNullTypeNode(typeNode, reader);
  const outerAlias = readInferredNullableAlias(nullableType, reader);
  return outerAlias ? { node: undefined, outerAlias } : { node: undefined };
};
