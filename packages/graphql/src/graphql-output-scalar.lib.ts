import type { Type, TypeNode, TypeQueryNode, UnionTypeNode } from 'typescript';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import type { Read } from './graphql-model-read.lib';
import { absent, ok, rejected } from './graphql-model-read.lib';
import type { OutputScope } from './graphql-output-alias.lib';
import { resolveOutputAlias, scalarTypeQuery } from './graphql-output-alias.lib';

type TS = typeof import('typescript');
export type ScalarShape = {
  readonly nullable: boolean;
  readonly undefinable: boolean;
  readonly item?: ScalarShape;
};
type ScalarOutput = { readonly query: TypeQueryNode; readonly shape: ScalarShape };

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
  type: Type,
  reader: ModelTypeReader,
  scope: OutputScope,
): Read<ScalarOutput> => {
  const hasScalar = members.some(
    (member) => readScalarOutput(member, type, reader, scope).kind !== 'absent',
  );
  return hasScalar
    ? rejected(
        'GqlOutput cannot be mixed with other types in a union or intersection. Use one scalar with optional null or undefined.',
      )
    : absent;
};

// The checker collapses unknown | null to unknown, but the annotation still carries the contract.
const readUnion = (
  node: UnionTypeNode,
  type: Type,
  reader: ModelTypeReader,
  scope: OutputScope,
): Read<ScalarOutput> => {
  const { ts } = reader;
  const members = node.types.filter((member) => !isNullishTypeNode(member, ts));
  if (members.length !== 1) return readMixedMembers(members, type, reader, scope);
  const output = readScalarOutput(members[0], type, reader, scope);
  if (output.kind !== 'ok') return output;
  const { query, shape } = output.value;
  return ok({
    query,
    shape: {
      ...shape,
      nullable: shape.nullable || node.types.some((t) => isNullTypeNode(t, ts)),
      undefinable:
        shape.undefinable || node.types.some((t) => t.kind === ts.SyntaxKind.UndefinedKeyword),
    },
  });
};

const readArray = (
  element: TypeNode,
  type: Type,
  reader: ModelTypeReader,
  scope: OutputScope,
): Read<ScalarOutput> => {
  const { type: inner, ...shape } = withoutNullish(type, reader);
  const itemType = arrayElement(inner, reader);
  const item = readScalarOutput(element, itemType ?? inner, reader, scope);
  if (item.kind !== 'ok') return item;
  if (!itemType) return rejected('GqlOutput array annotation does not match the declared type.');
  return ok({ query: item.value.query, shape: { ...shape, item: item.value.shape } });
};

export const readScalarOutput = (
  annotation: TypeNode | undefined,
  type: Type,
  reader: ModelTypeReader,
  scope?: OutputScope,
): Read<ScalarOutput> => {
  const { checker, ts } = reader;
  const output = resolveOutputAlias(annotation, checker, ts, scope);
  if (!output) return absent;
  const { node } = output;
  if (ts.isUnionTypeNode(node)) return readUnion(node, type, reader, output.scope);
  if (ts.isIntersectionTypeNode(node))
    return readMixedMembers(node.types, type, reader, output.scope);
  const element = getArrayElementTypeNode(node, ts);
  if (element) return readArray(element, type, reader, output.scope);
  const query = scalarTypeQuery(output, checker, ts);
  if (query.kind !== 'ok') return query;
  const { nullable, undefinable } = withoutNullish(type, reader);
  return ok({ query: query.value, shape: { nullable, undefinable } });
};
