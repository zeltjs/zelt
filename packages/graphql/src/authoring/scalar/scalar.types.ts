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
