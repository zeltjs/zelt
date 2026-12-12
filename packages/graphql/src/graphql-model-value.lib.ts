import { getTypeAliasDeclaration, resolveGqlOutputScalarRef } from './gql-output-ref.lib';
import type { GraphqlModelValue } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { arrayElement, withoutNullish } from './graphql-model-checker.lib';
import type { GraphqlScalarRef } from './type-to-graphql.lib';

type Type = import('typescript').Type;
type TypeNode = import('typescript').TypeNode;
type Value = GraphqlModelValue<GraphqlScalarRef>;

// Recognize the optional ID marker before interpreting any underlying primitive brand.
const isGraphqlId = (type: Type, reader: ModelTypeReader): boolean => {
  const { checker } = reader;
  const brand = checker.getPropertyOfType(type, '__zeltGraphqlScalar');
  if (!brand || !checker.isTypeAssignableTo(type, checker.getStringType())) return false;
  const value = checker.getNonNullableType(checker.getTypeOfSymbol(brand));
  return value.isStringLiteral() && value.value === 'ID';
};

const scalarValue = (type: Type, reader: ModelTypeReader): Value => {
  const { flags } = type;
  const { TypeFlags } = reader.ts;
  if (flags & TypeFlags.BooleanLike) return { kind: 'scalar', name: 'boolean' };
  if (flags & TypeFlags.StringLike) return { kind: 'scalar', name: 'string' };
  if (flags & TypeFlags.NumberLike) return { kind: 'scalar', name: 'number' };
  if (type.isIntersection()) {
    if (type.types.some((member) => Boolean(member.flags & TypeFlags.StringLike)))
      return { kind: 'scalar', name: 'string' };
    if (type.types.some((member) => Boolean(member.flags & TypeFlags.NumberLike)))
      return { kind: 'scalar', name: 'number' };
  }
  return { kind: 'opaque' };
};

const isBooleanUnion = (type: Type, reader: ModelTypeReader): boolean =>
  type.isUnion() &&
  type.types.every((member) => Boolean(member.flags & reader.ts.TypeFlags.BooleanLike));

// `GqlOutput<typeof Scalar>` evaluates to the scalar's output type, so the checker cannot tell a
// custom scalar from its underlying primitive; only the declared annotation still names it.
const unaliased = (node: TypeNode, reader: ModelTypeReader): TypeNode => {
  const { ts } = reader;
  if (ts.isParenthesizedTypeNode(node)) return unaliased(node.type, reader);
  if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword)
    return unaliased(node.type, reader);
  const alias = getTypeAliasDeclaration(node, reader.checker, ts);
  return alias && (ts.isUnionTypeNode(alias.type) || ts.isArrayTypeNode(alias.type))
    ? unaliased(alias.type, reader)
    : node;
};

const isNullishNode = (node: TypeNode, reader: ModelTypeReader): boolean => {
  const { ts } = reader;
  return (
    node.kind === ts.SyntaxKind.UndefinedKeyword ||
    (ts.isLiteralTypeNode(node) && node.literal.kind === ts.SyntaxKind.NullKeyword)
  );
};

const nonNullNode = (node: TypeNode | undefined, reader: ModelTypeReader) => {
  if (!node) return undefined;
  const unwrapped = unaliased(node, reader);
  if (!reader.ts.isUnionTypeNode(unwrapped)) return node;
  const members = unwrapped.types.filter((member) => !isNullishNode(member, reader));
  return members.length === 1 ? members[0] : undefined;
};

const ARRAY_NAMES = new Set(['Array', 'ReadonlyArray']);

const genericArrayElement = (node: TypeNode, reader: ModelTypeReader) => {
  const { ts } = reader;
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;
  return ARRAY_NAMES.has(node.typeName.text) ? node.typeArguments?.[0] : undefined;
};

const elementNode = (node: TypeNode | undefined, reader: ModelTypeReader) => {
  if (!node) return undefined;
  const unwrapped = unaliased(node, reader);
  return reader.ts.isArrayTypeNode(unwrapped)
    ? unwrapped.elementType
    : genericArrayElement(unwrapped, reader);
};

const customScalar = (
  node: TypeNode | undefined,
  reader: ModelTypeReader,
): GraphqlScalarRef | undefined =>
  node && resolveGqlOutputScalarRef(node, node.getSourceFile(), reader.checker, reader.ts);

const nonNullValue = (type: Type, reader: ModelTypeReader, node: TypeNode | undefined): Value => {
  const scalar = customScalar(node, reader);
  if (scalar) return { kind: 'custom', scalar };
  if (isGraphqlId(type, reader)) return { kind: 'scalar', name: 'ID' };
  const element = arrayElement(type, reader);
  if (element)
    return { kind: 'array', item: readModelValue(element, reader, elementNode(node, reader)) };
  if (isBooleanUnion(type, reader)) return { kind: 'scalar', name: 'boolean' };
  return type.isUnion() ? { kind: 'opaque' } : scalarValue(type, reader);
};

/**
 * The value a model property declares: `ID`, `string`, `number`, `boolean`, a custom scalar
 * declared as `GqlOutput<typeof Scalar>`, their arrays and nullable forms. Anything else is
 * opaque, which only private (`$`) properties may hold. Custom scalars are recognized only when
 * `node`, the declared annotation, is given.
 */
export const readModelValue = (type: Type, reader: ModelTypeReader, node?: TypeNode): Value => {
  const split = withoutNullish(type, reader);
  const value = nonNullValue(split.type, reader, nonNullNode(node, reader));
  const nullable: Value = split.nullable ? { kind: 'nullable', inner: value } : value;
  return split.undefinable ? { kind: 'optional', inner: nullable } : nullable;
};

export const isPublicValue = <TScalar>(value: GraphqlModelValue<TScalar>): boolean =>
  value.kind === 'scalar' ||
  value.kind === 'custom' ||
  ((value.kind === 'nullable' || value.kind === 'optional') && isPublicValue(value.inner)) ||
  (value.kind === 'array' && isPublicValue(value.item));
