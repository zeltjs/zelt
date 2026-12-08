import { toGraphqlTypeName } from './graphql-name.lib';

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

// What a marked value says about its scalar: the name and the value type. The value type sits
// behind a function so that a type operation either leaves it whole or visibly breaks it.
type GqlScalarMark<TName extends string, TOutput> = {
  readonly name: TName;
  readonly value: () => TOutput;
};

// Null and undefined cannot carry a property, so they stay as they are and the marker goes on
// every other member of the value type.
type Marked<TOutput, TMark> = TOutput extends null | undefined
  ? TOutput
  : TOutput & { __zeltGraphqlScalar?: TMark };

/**
 * The value type of a scalar, marked with the scalar's name and value type. Schema generation
 * reads the marker from the type, so the value is published as the scalar wherever TypeScript
 * still sees this type. The marker is optional: a plain value of the scalar's value type is
 * assignable.
 */
export type GqlOutput<TScalar> =
  TScalar extends GqlScalar<infer TName, infer TOutput>
    ? Marked<TOutput, GqlScalarMark<TName, TOutput>>
    : never;

// The name is read from the type. A name widened to `string` and the empty name name no scalar,
// and `ID` is the marker of the built-in scalar, which no codec serves.
type ScalarName<TName extends string> = string extends TName
  ? never
  : TName extends '' | 'ID'
    ? never
    : TName;

export const gqlScalar = <const TName extends string, TOutput>(
  name: ScalarName<TName>,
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

const parseGqlScalarName = (record: object): string | undefined => {
  const name = readProperty(record, 'name');
  return typeof name === 'string' && name.length > 0 && name !== 'ID' ? name : undefined;
};

const parseGqlScalarCodec = (value: unknown): AnyGqlScalar['codec'] | undefined => {
  const codecRecord = toObject(value);
  if (!codecRecord) return undefined;

  const serialize = readProperty(codecRecord, 'serialize');
  if (typeof serialize !== 'function') return undefined;

  const parseValue = readProperty(codecRecord, 'parseValue');
  if (parseValue !== undefined && typeof parseValue !== 'function') return undefined;

  return parseValue === undefined ? { serialize } : { serialize, parseValue };
};

export const parseGqlScalar = (value: unknown): AnyGqlScalar | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  if (readProperty(record, 'kind') !== 'zelt.graphql.scalar') return undefined;

  const name = parseGqlScalarName(record);
  if (!name) return undefined;

  const codec = parseGqlScalarCodec(readProperty(record, 'codec'));
  return codec ? { kind: 'zelt.graphql.scalar', name, codec } : undefined;
};

export const isGqlScalar = (value: unknown): boolean => parseGqlScalar(value) !== undefined;

/**
 * The scalars an endpoint registers, by the GraphQL name each is published under.
 * @throws {Error} when an entry is not a scalar, or two entries are published under one name
 */
export const indexGqlScalars = (scalars: readonly unknown[]): ReadonlyMap<string, AnyGqlScalar> => {
  const byName = new Map<string, AnyGqlScalar>();
  for (const value of scalars) {
    const scalar = parseGqlScalar(value);
    if (!scalar) {
      throw new Error(
        'GraphQL scalars must be the values gqlScalar() returns: graphql({ scalars })',
      );
    }
    const name = toGraphqlTypeName(scalar.name);
    const taken = byName.get(name);
    if (taken) {
      const both = taken.name === scalar.name ? '' : ` (${taken.name} and ${scalar.name})`;
      throw new Error(
        `GraphQL scalar ${name} is registered twice${both}. A schema holds one scalar of a name: register one of them in graphql({ scalars: [...] }).`,
      );
    }
    byName.set(name, scalar);
  }
  return byName;
};
