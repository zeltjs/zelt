export type GraphqlModelScalar = 'ID' | 'string' | 'number' | 'boolean';

export type GraphqlModelBinding = {
  readonly resolver: string;
  readonly method: string;
};

/**
 * `TScalar` identifies a custom scalar. Analysis only knows where the scalar is exported, so it
 * holds a module reference; the manifest holds the GraphQL scalar name read from that export.
 */
export type GraphqlModelValue<TScalar = string> =
  | { kind: 'scalar'; readonly name: GraphqlModelScalar }
  | { kind: 'custom'; readonly scalar: TScalar }
  | { kind: 'array'; readonly item: GraphqlModelValue<TScalar> }
  | { kind: 'nullable'; readonly inner: GraphqlModelValue<TScalar> }
  | { kind: 'optional'; readonly inner: GraphqlModelValue<TScalar> }
  | { kind: 'opaque' };

export type GraphqlModelProperty<TScalar = string> = {
  readonly name: string;
  readonly optional: boolean;
  readonly value: GraphqlModelValue<TScalar>;
};

/**
 * `properties` are the values a reference is hydrated with. An identity model has no provider,
 * so only its `id` is known and every other field is resolved from that id.
 */
export type GraphqlModelDefinition<TScalar = string> =
  | {
      kind: 'identity';
      readonly properties: readonly GraphqlModelProperty<TScalar>[];
    }
  | {
      kind: 'provided';
      readonly provider: GraphqlModelBinding;
      readonly mode: 'single' | 'batch';
      readonly properties: readonly GraphqlModelProperty<TScalar>[];
    };

export type GraphqlModelResultShape =
  | { kind: 'one'; readonly nullable: boolean }
  | { kind: 'many'; readonly nullable: boolean; readonly itemNullable: boolean };

export type GraphqlModelField<TScalar = string> =
  | {
      kind: 'query';
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
    }
  | {
      kind: 'relation';
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
      readonly dependencies: readonly string[];
      readonly mode: 'single' | 'batch';
    }
  | {
      kind: 'computed';
      readonly dependencies: readonly string[];
      readonly mode: 'single' | 'batch';
      readonly value: GraphqlModelValue<TScalar>;
    };

export type GraphqlModels = Readonly<Record<string, GraphqlModelDefinition>>;
export type GraphqlModelFields = Readonly<
  Record<string, Readonly<Record<string, GraphqlModelField>>>
>;
