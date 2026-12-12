import type {
  InterfaceDeclaration,
  TypeAliasDeclaration,
  TypeChecker,
  TypeNode,
  TypeParameterDeclaration,
  TypeReferenceNode,
} from 'typescript';

import type { Read } from './graphql-model-read.lib';
import { absent, ok, rejected } from './graphql-model-read.lib';

type TS = typeof import('typescript');
export type OutputScope = readonly {
  readonly declaration: TypeAliasDeclaration | InterfaceDeclaration;
  readonly reference: TypeReferenceNode;
}[];
type OutputNode = { readonly node: TypeNode; readonly scope: OutputScope };

const resolveTypeReferenceSymbol = (
  typeNode: TypeReferenceNode,
  checker: TypeChecker,
  ts: TS,
): import('typescript').Symbol | undefined => {
  const symbol = checker.getSymbolAtLocation(typeNode.typeName);
  if (!symbol) return undefined;
  return (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
};

// An argument belongs to the caller's scope, while a default can refer to earlier parameters.
const argumentFor = (
  parameter: TypeParameterDeclaration,
  scope: OutputScope,
): OutputNode | undefined => {
  const index = scope.findIndex(({ declaration }) => declaration === parameter.parent);
  const frame = scope[index];
  if (!frame) return undefined;
  const position = frame.declaration.typeParameters?.indexOf(parameter);
  if (position === undefined) return undefined;
  const argument = frame.reference.typeArguments?.[position];
  if (argument) return { node: argument, scope: scope.slice(0, index) };
  return parameter.default && { node: parameter.default, scope: scope.slice(0, index + 1) };
};

export const referenceDeclaration = (node: TypeReferenceNode, checker: TypeChecker, ts: TS) =>
  resolveTypeReferenceSymbol(node, checker, ts)?.declarations?.[0];

const expandReference = (
  reference: TypeReferenceNode,
  scope: OutputScope,
  checker: TypeChecker,
  ts: TS,
): OutputNode | undefined => {
  const declaration = referenceDeclaration(reference, checker, ts);
  if (!declaration) return undefined;
  if (ts.isTypeParameterDeclaration(declaration)) return argumentFor(declaration, scope);
  if (!ts.isTypeAliasDeclaration(declaration)) return undefined;
  if (declaration.name.text === 'GqlOutput') return undefined;
  if (scope.some((frame) => frame.declaration === declaration)) return undefined;
  return { node: declaration.type, scope: [...scope, { declaration, reference }] };
};

export const resolveOutputAlias = (
  node: TypeNode | undefined,
  checker: TypeChecker,
  ts: TS,
  scope: OutputScope = [],
): OutputNode | undefined => {
  if (!node) return undefined;
  if (ts.isParenthesizedTypeNode(node)) return resolveOutputAlias(node.type, checker, ts, scope);
  if (!ts.isTypeReferenceNode(node)) return { node, scope };
  const next = expandReference(node, scope, checker, ts);
  return next ? resolveOutputAlias(next.node, checker, ts, next.scope) : { node, scope };
};

export const modelOutputScope = (
  nodeType: TypeNode | undefined,
  checker: TypeChecker,
  ts: TS,
): OutputScope => {
  const output = resolveOutputAlias(nodeType, checker, ts);
  if (!output) return [];
  const { node, scope } = output;
  if (!ts.isTypeReferenceNode(node)) return scope;
  const declaration = referenceDeclaration(node, checker, ts);
  return declaration && ts.isInterfaceDeclaration(declaration)
    ? [...scope, { declaration, reference: node }]
    : scope;
};

export const scalarTypeQuery = (
  { node, scope }: OutputNode,
  checker: TypeChecker,
  ts: TS,
): Read<import('typescript').TypeQueryNode> => {
  if (!ts.isTypeReferenceNode(node)) return absent;
  if (resolveTypeReferenceSymbol(node, checker, ts)?.name !== 'GqlOutput') return absent;
  const argument = resolveOutputAlias(node.typeArguments?.[0], checker, ts, scope);
  return argument && ts.isTypeQueryNode(argument.node)
    ? ok(argument.node)
    : rejected('GqlOutput requires a scalar value. Use GqlOutput<typeof MyScalar>.');
};
