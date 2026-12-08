import type { GqlOutput, GqlScalar } from './gql-scalar.lib';
import type { ID } from './graphql-id.types';

type TS = typeof import('typescript');
type Type = import('typescript').Type;
type Checker = import('typescript').TypeChecker;

type MarkerReader = { readonly checker: Checker; readonly ts: TS };

// The marker is written by the types `GqlOutput` and `ID` and read here by property name. The
// names are checked against those types, so renaming one side without the other fails to compile.
type ScalarMarked = GqlOutput<GqlScalar<'Name', object>>;
type MarkerKey = keyof ScalarMarked & Exclude<keyof ID, keyof string>;
type ScalarMark = NonNullable<ScalarMarked[MarkerKey]>;

const MARKER_PROPERTY = '__zeltGraphqlScalar' satisfies MarkerKey;
const NAME_PROPERTY = 'name' satisfies keyof ScalarMark;
const VALUE_PROPERTY = 'value' satisfies keyof ScalarMark;
const ID_MARK = 'ID' satisfies NonNullable<ID[MarkerKey]>;

/** The marker is a fact about the type, never a field of the schema. */
export const isGraphqlScalarMarkerProperty = (name: string): boolean => name === MARKER_PROPERTY;

const propertyType = (type: Type, name: string, checker: Checker): Type | undefined => {
  const property = checker.getPropertyOfType(type, name);
  return property && checker.getTypeOfSymbol(property);
};

export type GraphqlScalarMarker =
  | { kind: 'id' }
  | {
      kind: 'scalar';
      readonly name: string;
      /** The value type the marker states: what the scalar of that name serializes. */
      readonly value: Type;
    }
  /** The type is marked, and can be published neither as a scalar nor as its plain type. */
  | { kind: 'broken'; readonly problem: string };

const membersOf = (type: Type): readonly Type[] => (type.isUnion() ? type.types : [type]);

// A primitive holds no property at runtime, so whatever an intersection adds to one is a brand
// that exists in the type alone.
const isPrimitive = (type: Type, { ts }: MarkerReader): boolean => {
  const { StringLike, NumberLike, BigIntLike, BooleanLike, ESSymbolLike } = ts.TypeFlags;
  const primitive = StringLike | NumberLike | BigIntLike | BooleanLike | ESSymbolLike;
  const parts = type.isIntersection() ? type.types : [type];
  return parts.some((part) => Boolean(part.flags & primitive));
};

// A value type takes a property it declares, and one whose name its index signatures accept: a
// string index takes every name, as `Record<string, string>` takes `id`, and a number index takes a
// numeric name such as `1`. The type of the property is already checked: the object is
// assignable to the value type. A pattern key such as `x-${string}` takes no name here, because
// the checker of the oldest supported TypeScript has no public way to compare a name with it.
const takes = (value: Type, name: string, { checker, ts }: MarkerReader): boolean => {
  if (checker.getPropertiesOfType(value).some((property) => property.name === name)) return true;
  const numeric = String(Number(name)) === name;
  return checker.getIndexInfosOfType(value).some((info) => {
    const { flags } = info.keyType;
    return (
      Boolean(flags & ts.TypeFlags.String) || (numeric && Boolean(flags & ts.TypeFlags.Number))
    );
  });
};

// An object may own every property its type declares. The scalar serializes its value type, so a
// property that the members of the value type the object stands for do not take would be dropped,
// and assignability alone lets an added property through.
const addedProperties = (type: Type, value: Type, reader: MarkerReader): readonly string[] => {
  const { checker } = reader;
  const added = membersOf(type)
    .filter((member) => !isPrimitive(member, reader))
    .flatMap((member) => {
      const values = membersOf(value).filter((valueMember) =>
        checker.isTypeAssignableTo(member, valueMember),
      );
      return checker
        .getPropertiesOfType(member)
        .map((property) => property.name)
        .filter(
          (name) =>
            name !== MARKER_PROPERTY &&
            !values.some((valueMember) => takes(valueMember, name, reader)),
        );
    });
  return [...new Set(added)].toSorted();
};

// The marker survives a spread, an intersection, an interface extension and a mapped type, where
// the type may no longer be a value of the scalar. It still is one when the scalar can serialize
// it and loses nothing of it: a part of the value type, with or without brands, is.
const valueProblem = (
  type: Type,
  name: string,
  value: Type,
  reader: MarkerReader,
): string | undefined => {
  const { checker } = reader;
  const marked = `GraphQL scalar ${name} cannot publish ${checker.typeToString(type)}: the type is marked as the scalar ${name}`;
  const valueType = `the scalar's value type ${checker.typeToString(value)}`;
  if (!checker.isTypeAssignableTo(type, value)) {
    return `${marked} but is not assignable to ${valueType}, so it is published neither as ${name} nor as its plain type. A type operation changed the value: make it leave the ${name} value as it is, or keep the value out of it.`;
  }
  const added = addedProperties(type, value, reader);
  if (added.length === 0) return undefined;
  return `${marked} and declares ${added.join(', ')}, which ${valueType} does not take. The scalar serializes its value type and would drop what the type adds, so it is published neither as ${name} nor as an object type. Declare a type that holds the ${name} value in a property.`;
};

const twoMarkers = (type: Type, marker: Type, checker: Checker): string =>
  `GraphQL scalar marker conflict: ${checker.typeToString(type)} carries the markers of two scalars (${checker.typeToString(marker)}). A value is published as one scalar: do not intersect the value types of two scalars, and do not pass the value type of a scalar to ID.`;

const unnamed = (type: Type, marker: Type, checker: Checker): string =>
  `GraphQL scalar has no name: the marker of ${checker.typeToString(type)} is ${checker.typeToString(marker)}. Declare the scalar with a literal name, gqlScalar('Name', { ... }), so that GqlOutput<typeof scalar> carries it.`;

const rewritten = (type: Type, marker: Type, checker: Checker): string =>
  `GraphQL scalar marker is broken: a type operation rewrote the marker of ${checker.typeToString(type)} to ${checker.typeToString(marker)}, which no longer states the scalar's name and value type, so the type is published neither as a scalar nor as an object type. Keep functions as they are in a mapped type that is applied to nested properties, or keep the scalar value out of it.`;

const anyScalarValue = (name: string): string =>
  `GraphQL scalar ${name} cannot use 'any' as its value type: declare an explicit parameter type in gqlScalar('${name}', { serialize: (value: MyType) => ... }).`;

const validateScalarValue = (
  type: Type,
  name: string,
  value: Type,
  reader: MarkerReader,
): GraphqlScalarMarker => {
  if (value.flags & reader.ts.TypeFlags.Any) {
    return { kind: 'broken', problem: anyScalarValue(name) };
  }
  const problem = valueProblem(type, name, reader.checker.getNonNullableType(value), reader);
  return problem === undefined ? { kind: 'scalar', name, value } : { kind: 'broken', problem };
};

// The marker states the name in `name` and the value type as what `value` returns.
const readScalar = (
  type: Type,
  marked: Type,
  reader: MarkerReader,
): GraphqlScalarMarker | undefined => {
  const { checker, ts } = reader;
  const nameProperty = propertyType(marked, NAME_PROPERTY, checker);
  const valueProperty = propertyType(marked, VALUE_PROPERTY, checker);
  // A mapped type that replaced the marker with a type of its own left no scalar to publish.
  if (!nameProperty || !valueProperty) return undefined;
  const [signature] = checker.getSignaturesOfType(
    checker.getNonNullableType(valueProperty),
    ts.SignatureKind.Call,
  );
  // A mapped type applied to nested properties reaches into the marker. The type still says it
  // was a scalar, so it is not passed over as a plain type.
  if (!signature) return { kind: 'broken', problem: rewritten(type, marked, checker) };
  const name = checker.getNonNullableType(nameProperty);
  if (!name.isStringLiteral()) {
    const problem = name.flags & ts.TypeFlags.String ? unnamed : rewritten;
    return { kind: 'broken', problem: problem(type, marked, checker) };
  }
  return validateScalarValue(type, name.value, checker.getReturnTypeOfSignature(signature), reader);
};

// `ID` marks a string, so the value type of the built-in scalar is `string`.
const readId = (type: Type, reader: MarkerReader): GraphqlScalarMarker => {
  const problem = valueProblem(type, ID_MARK, reader.checker.getStringType(), reader);
  return problem === undefined ? { kind: 'id' } : { kind: 'broken', problem };
};

/**
 * The scalar a type is marked as, read from the type the checker resolved. `ID` puts the literal
 * `'ID'` on a type and `GqlOutput` puts the scalar's name and value type, so the marker tells
 * which scalar the value is published as and whether the type is still that scalar's value. The
 * marker travels with the type through aliases, type arguments, mapped types and inference.
 *
 * A marker that a type operation replaced with something else marks nothing, and the type is
 * its plain self. A union is marked only when all its members carry one scalar; otherwise the
 * caller reads the members one by one. `type` must hold no null or undefined.
 */
export const readGraphqlScalarMarker = (
  type: Type,
  reader: MarkerReader,
): GraphqlScalarMarker | undefined => {
  const { checker, ts } = reader;
  const marker = propertyType(type, MARKER_PROPERTY, checker);
  if (!marker) return undefined;
  const marked = checker.getNonNullableType(marker);
  if (marked.isStringLiteral()) return marked.value === ID_MARK ? readId(type, reader) : undefined;
  // Two markers on one value intersect: scalars of two names reduce to never, and `ID` beside a
  // scalar or two value types under one name stay an intersection.
  if (marked.flags & ts.TypeFlags.Never || marked.isIntersection()) {
    return { kind: 'broken', problem: twoMarkers(type, marked, checker) };
  }
  // The members of a union carry different scalars, which the caller meets member by member.
  return marked.isUnion() ? undefined : readScalar(type, marked, reader);
};
