import type {
  TypeAliasDeclaration,
  TypeChecker,
  TypeNode,
  TypeQueryNode,
  TypeReferenceNode,
} from 'typescript';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import type { Read } from './graphql-model-read.lib';
import { absent, ok, rejected } from './graphql-model-read.lib';

type TS = typeof import('typescript');

export const referenceDeclaration = (node: TypeReferenceNode, checker: TypeChecker, ts: TS) => {
  const symbol = checker.getSymbolAtLocation(node.typeName);
  if (!symbol) return undefined;
  const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return target.declarations?.[0];
};

const outputAlias = (node: TypeReferenceNode, { checker, ts }: ModelTypeReader) => {
  const declaration = referenceDeclaration(node, checker, ts);
  return declaration && ts.isTypeAliasDeclaration(declaration) ? declaration : undefined;
};

const isOutputMarker = (
  alias: TypeAliasDeclaration | undefined,
  { ts, checker }: ModelTypeReader,
): boolean => {
  if (alias?.name.text !== 'GqlOutput' || !ts.isConditionalTypeNode(alias.type)) return false;
  const kind = checker.getTypeFromTypeNode(alias.type.extendsType).getProperty('kind');
  if (!kind) return false;
  const tag = checker.getTypeOfSymbol(kind);
  return tag.isStringLiteral() && tag.value === 'zelt.graphql.scalar';
};

// Only detect unsupported markers here. Object properties have their own output annotations.
export const containsScalar = (nodes: readonly TypeNode[], reader: ModelTypeReader): boolean => {
  const { ts } = reader;
  const seen = new Set<TypeAliasDeclaration>();
  const visit = (node: TypeNode): boolean => {
    if (ts.isTypeReferenceNode(node)) return visitReference(node);
    if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node)) return node.types.some(visit);
    if (ts.isParenthesizedTypeNode(node) || ts.isTypeOperatorNode(node)) return visit(node.type);
    return ts.isArrayTypeNode(node) && visit(node.elementType);
  };
  const visitReference = (node: TypeReferenceNode): boolean => {
    if (node.typeArguments?.some(visit)) return true;
    const alias = outputAlias(node, reader);
    if (!alias || seen.has(alias)) return false;
    seen.add(alias);
    return isOutputMarker(alias, reader) || visit(alias.type);
  };
  return nodes.some(visit);
};

const scalarMarker = (node: TypeReferenceNode, reader: ModelTypeReader) => {
  const alias = outputAlias(node, reader);
  if (!alias) return undefined;
  if (isOutputMarker(alias, reader)) return node;
  if (alias.typeParameters || !reader.ts.isTypeReferenceNode(alias.type)) return undefined;
  return isOutputMarker(outputAlias(alias.type, reader), reader) ? alias.type : undefined;
};

const readScalarArgument = (marker: TypeReferenceNode | undefined, ts: TS): Read<TypeQueryNode> => {
  const argument = marker?.typeArguments?.[0];
  return argument && ts.isTypeQueryNode(argument) && ts.isIdentifier(argument.exprName)
    ? ok(argument)
    : rejected('Use GqlOutput<typeof MyScalar> directly or declare a non-generic alias for it.');
};

export const scalarTypeQuery = (node: TypeNode, reader: ModelTypeReader): Read<TypeQueryNode> => {
  if (!reader.ts.isTypeReferenceNode(node)) return absent;
  const marker = scalarMarker(node, reader);
  if (!marker && !containsScalar([node], reader)) return absent;
  return readScalarArgument(marker, reader.ts);
};
