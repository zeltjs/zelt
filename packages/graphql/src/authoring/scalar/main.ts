import { match, P } from 'ts-pattern';
import type { Read, TypeReader } from '../../read/main';
import { absent, ok, rejected } from '../../read/main';
import { isPublicName, reservedNames } from '../../runtime/names/main';

export type GqlScalarCodec<TOutput> = {
  readonly serialize: (value: TOutput) => unknown;
  readonly parseValue?: (value: unknown) => TOutput;
};

export type GqlScalar<TName extends string, TOutput> = {
  kind: 'zelt.graphql.scalar';
  readonly name: TName;
  readonly codec: GqlScalarCodec<TOutput>;
};

export type AnyGqlScalar = {
  kind: 'zelt.graphql.scalar';
  readonly name: string;
  readonly codec: {
    readonly serialize: unknown;
    readonly parseValue?: unknown;
  };
};

const MARKER = '__zeltGraphqlScalar';
const ID_MARKER = '__zeltGraphqlId';

/**
 * Marks a type as the GraphQL scalar `TName`. The schema generator reads this property through the
 * type checker, so aliases, generics and utility types keep the scalar. It is optional, so plain
 * values of the output type stay assignable.
 */
type GqlScalarBrand<TName extends string> = { readonly [MARKER]?: TName };
// `unknown & brand` collapses to the brand alone, which no number or object literal is assignable to.
// Every non-nullish value is assignable to this union; the index signature admits object literals.
type GqlAnyValue =
  | string
  | number
  | bigint
  | boolean
  | symbol
  | object
  | { readonly [key: string]: unknown };

export type GqlOutput<TScalar> =
  TScalar extends GqlScalar<infer TName, infer TOutput>
    ? unknown extends TOutput
      ? GqlAnyValue & GqlScalarBrand<TName>
      : (NonNullable<TOutput> & GqlScalarBrand<TName>) | Extract<TOutput, null | undefined>
    : never;

/**
 * A string that the generated schema exposes as GraphQL `ID`.
 *
 * Plain `string` stays `String`; only properties declared with this type become `ID`, unless
 * wrapped by a custom scalar (`GqlOutput<typeof CustomScalar>`), which owns the output type.
 * The optional marker preserves the underlying type, including its brands.
 */
export type ID<T extends string = string> = T & { [ID_MARKER]?: 'ID' };

/** A name a custom scalar may take: a GraphQL name that no built-in or root type uses. */
const isCustomScalarName = (name: string): boolean =>
  isPublicName(name) && !reservedNames.has(name);

/** The name must be a literal: it is the scalar's identity in the type and in the schema. */
export const gqlScalar = <const TName extends string, TOutput>(
  name: TName,
  codec: GqlScalarCodec<TOutput>,
): GqlScalar<TName, TOutput> => ({
  kind: 'zelt.graphql.scalar',
  name,
  codec,
});

const toObject = (value: unknown): object | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value;
};

const readProperty = (value: object, key: string): unknown => Reflect.get(value, key);

const parseCodec = (value: unknown): AnyGqlScalar['codec'] | undefined =>
  match(value)
    .with({ serialize: P.nonNullable }, (codec) => {
      if (Array.isArray(codec) || typeof codec.serialize !== 'function') return undefined;
      const parseValue = readProperty(codec, 'parseValue');
      // A codec can use private instance state. Preserve its receiver across prebuilt parsing.
      return parseValue === undefined || typeof parseValue === 'function' ? codec : undefined;
    })
    .otherwise(() => undefined);

export const parseGqlScalar = (value: unknown): AnyGqlScalar | undefined => {
  const record = toObject(value);
  if (!record || readProperty(record, 'kind') !== 'zelt.graphql.scalar') return undefined;
  const name = readProperty(record, 'name');
  if (typeof name !== 'string' || !name) return undefined;
  const codec = parseCodec(readProperty(record, 'codec'));
  return codec ? { kind: 'zelt.graphql.scalar', name, codec } : undefined;
};

export const isGqlScalar = (value: unknown): boolean => parseGqlScalar(value) !== undefined;

/**
 * Indexes the scalars registered with `graphql({ scalars })` by name.
 * @throws {Error} for a value not created by gqlScalar(), an invalid name, or a repeated name.
 */
export const indexGqlScalars = (
  values: readonly AnyGqlScalar[],
): ReadonlyMap<string, AnyGqlScalar> => {
  const scalars = new Map<string, AnyGqlScalar>();
  for (const value of values) {
    if (!isGqlScalar(value))
      throw new Error('GraphQL scalars must be values created by gqlScalar()');
    if (!isCustomScalarName(value.name)) {
      throw new Error(`invalid GraphQL scalar name ${value.name}`);
    }
    if (scalars.has(value.name)) throw new Error(`Duplicate GraphQL scalar: ${value.name}`);
    scalars.set(value.name, value);
  }
  return scalars;
};

type Type = import('typescript').Type;

// A custom scalar codec owns the complete value, even when its input type is `ID`.
const brandName = (member: Type, reader: TypeReader): Read<string> => {
  const property = reader.checker.getPropertyOfType(member, MARKER);
  if (!property) {
    if (!reader.checker.getPropertyOfType(member, ID_MARKER)) return absent;
    return reader.checker.isTypeAssignableTo(member, reader.checker.getStringType())
      ? ok('ID')
      : rejected('ID must be a string');
  }
  const value = reader.checker.getNonNullableType(reader.checker.getTypeOfSymbol(property));
  if (!value.isStringLiteral())
    return rejected(
      `scalar brand must be one string literal; got ${reader.checker.typeToString(value)}`,
    );
  return isCustomScalarName(value.value)
    ? ok(value.value)
    : rejected(`invalid GraphQL scalar name ${value.value}`);
};

/**
 * Reads the scalar brand of a non-nullish value type. Every member of a union must carry the same
 * brand (boolean and `unknown` outputs are unions); mixing branded and plain members is rejected.
 * Callers must check this before reading arrays, primitives or objects, because a branded output
 * can itself be any of those.
 */
export const readScalarName = (type: Type, reader: TypeReader): Read<string> => {
  const reads = (type.isUnion() ? type.types : [type]).map((member) => brandName(member, reader));
  const invalid = reads.find((read) => read.kind === 'rejected');
  if (invalid) return invalid;
  const names = new Set(reads.flatMap((read) => (read.kind === 'ok' ? [read.value] : [])));
  if (names.size === 0) return absent;
  if (reads.some((read) => read.kind === 'absent')) {
    return rejected(`mixes scalar ${[...names].join(', ')} with other values`);
  }
  const [name] = names;
  if (names.size > 1 || name === undefined) {
    return rejected(`mixes scalars ${[...names].join(', ')}`);
  }
  return ok(name);
};
