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

/**
 * Marks a type as the GraphQL scalar `TName`. The schema generator reads this property through the
 * type checker, so aliases, generics and utility types keep the scalar. It is optional, so plain
 * values of the output type stay assignable.
 */
export type GqlScalarBrand<TName extends string> = { readonly __zeltGraphqlScalar?: TName };

/** The property `GqlScalarBrand` declares; typed so renaming one side breaks the build. */
export const GQL_SCALAR_BRAND_PROPERTY: keyof GqlScalarBrand<string> = '__zeltGraphqlScalar';

const GRAPHQL_NAME = /^[_A-Za-z][_0-9A-Za-z]*$/;
const RESERVED_NAMES = new Set([
  'String',
  'Int',
  'Float',
  'Boolean',
  'ID',
  'Query',
  'Mutation',
  'Subscription',
]);

/** A name a custom scalar may take: a GraphQL name that no built-in or root type uses. */
export const isCustomScalarName = (name: string): boolean =>
  GRAPHQL_NAME.test(name) && !name.startsWith('__') && !RESERVED_NAMES.has(name);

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
    ? (unknown extends TOutput ? GqlAnyValue : TOutput) & GqlScalarBrand<TName>
    : never;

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

const parseGqlScalarName = (record: object): string | undefined => {
  const name = readProperty(record, 'name');
  return typeof name === 'string' ? name : undefined;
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
 * Indexes the scalars registered with `graphql({ scalars })` by name.
 * @throws {Error} for a value not created by gqlScalar(), an invalid name, or a repeated name.
 */
export const indexGqlScalars = (
  values: readonly AnyGqlScalar[],
): ReadonlyMap<string, AnyGqlScalar> => {
  const scalars = new Map<string, AnyGqlScalar>();
  for (const value of values) {
    const scalar = parseGqlScalar(value);
    if (!scalar) throw new Error('GraphQL scalars must be values created by gqlScalar()');
    if (!isCustomScalarName(scalar.name)) {
      throw new Error(`invalid GraphQL scalar name ${scalar.name}`);
    }
    if (scalars.has(scalar.name)) throw new Error(`Duplicate GraphQL scalar: ${scalar.name}`);
    // Keep the registered value: a codec's methods may use `this`.
    scalars.set(scalar.name, value);
  }
  return scalars;
};
