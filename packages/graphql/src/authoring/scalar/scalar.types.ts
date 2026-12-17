export type GqlScalarCodec<TOutput> = {
  readonly serialize: (value: TOutput) => unknown;
  readonly parseValue?: (value: unknown) => TOutput;
};

export type GqlScalar<TOutput> = {
  kind: 'zelt.graphql.scalar';
  readonly name: string;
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

export type GqlOutput<TScalar> = TScalar extends GqlScalar<infer TOutput> ? TOutput : never;
