import type { Type, TypeNode, TypeQueryNode, UnionTypeNode } from 'typescript';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import type { Read } from './graphql-model-read.lib';
import { absent, ok, rejected } from './graphql-model-read.lib';
import { containsScalar, scalarTypeQuery } from './graphql-output-alias.lib';

type TS = typeof import('typescript');
export type ScalarShape = {
  readonly nullable: boolean;
  readonly undefinable: boolean;
  readonly item?: ScalarShape;
};
type ScalarOutput = { readonly query: TypeQueryNode; readonly shape: ScalarShape };

export const propertyAnnotation = (symbol: import('typescript').Symbol, ts: TS) => {
  const declaration = symbol.valueDeclaration;
  if (!declaration) return undefined;
  return ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)
    ? declaration.type
    : undefined;
};

export const scalarDiagnostic = (node: TypeNode | undefined, reason: string): string => {
  if (!node) return reason;
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
  return `${file.fileName}:${line + 1}:${character + 1} ${reason}`;
};

export const unwrapReadonlyTypeNode = (
  typeNode: TypeNode | undefined,
  ts: TS,
): TypeNode | undefined => (typeNode && ts.isTypeOperatorNode(typeNode) ? typeNode.type : typeNode);

export const getArrayElementTypeNode = (
  typeNode: TypeNode | undefined,
  ts: TS,
): TypeNode | undefined => {
  const unwrapped = unwrapReadonlyTypeNode(typeNode, ts);
  if (!unwrapped) return undefined;
  if (ts.isArrayTypeNode(unwrapped)) return unwrapped.elementType;
  if (!ts.isTypeReferenceNode(unwrapped)) return undefined;
  if (!ts.isIdentifier(unwrapped.typeName)) return undefined;
  return ['Array', 'ReadonlyArray'].includes(unwrapped.typeName.text)
    ? unwrapped.typeArguments?.[0]
    : undefined;
};

const isNullTypeNode = (node: TypeNode, ts: TS): boolean =>
  ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword;

export const isNullishTypeNode = (node: TypeNode, ts: TS): boolean =>
  node.kind === ts.SyntaxKind.UndefinedKeyword || isNullTypeNode(node, ts);

const readMixedMembers = (
  members: readonly TypeNode[],
  reader: ModelTypeReader,
): Read<ScalarOutput> =>
  containsScalar(members, reader)
    ? rejected(
        'GqlOutput cannot be mixed with other types in a union or intersection. Use one scalar with optional null or undefined.',
      )
    : absent;

// The checker collapses unknown | null to unknown, so inspect each written member separately.
const readUnion = (
  node: UnionTypeNode,
  type: Type,
  reader: ModelTypeReader,
): Read<ScalarOutput> => {
  const { checker, ts } = reader;
  let nullable = false;
  let undefinable = false;
  const members = node.types.filter((member) => {
    const { flags } = checker.getTypeFromTypeNode(member);
    if (flags & ts.TypeFlags.Null) nullable = true;
    else if (flags & ts.TypeFlags.Undefined) undefinable = true;
    else return true;
    return false;
  });
  if (members.length !== 1) return readMixedMembers(members, reader);
  const output = readScalarOutput(members[0], type, reader);
  if (output.kind !== 'ok') return output;
  const { query, shape } = output.value;
  return ok({
    query,
    shape: {
      ...shape,
      nullable: shape.nullable || nullable,
      undefinable: shape.undefinable || undefinable,
    },
  });
};

const readArray = (element: TypeNode, type: Type, reader: ModelTypeReader): Read<ScalarOutput> => {
  const { type: inner, ...shape } = withoutNullish(type, reader);
  const itemType = arrayElement(inner, reader);
  const item = readScalarOutput(element, itemType ?? inner, reader);
  if (item.kind !== 'ok') return item;
  if (!itemType) return rejected('GqlOutput array annotation does not match the declared type.');
  return ok({ query: item.value.query, shape: { ...shape, item: item.value.shape } });
};

export const readScalarOutput = (
  node: TypeNode | undefined,
  type: Type,
  reader: ModelTypeReader,
): Read<ScalarOutput> => {
  const { ts } = reader;
  if (!node) return absent;
  if (ts.isParenthesizedTypeNode(node)) return readScalarOutput(node.type, type, reader);
  if (ts.isUnionTypeNode(node)) return readUnion(node, type, reader);
  if (ts.isIntersectionTypeNode(node)) return readMixedMembers(node.types, reader);
  const element = getArrayElementTypeNode(node, ts);
  if (element) return readArray(element, type, reader);
  const query = scalarTypeQuery(node, reader);
  if (query.kind !== 'ok') return query;
  const { nullable, undefinable } = withoutNullish(type, reader);
  return ok({ query: query.value, shape: { nullable, undefinable } });
};
