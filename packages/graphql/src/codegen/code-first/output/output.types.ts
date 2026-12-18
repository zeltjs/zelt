/**
 * A GraphQL output type decided once from its source type.
 * Nullability wraps a base type and never decides which base type it is.
 */
export type GraphqlOutput = GraphqlNullableOutput | GraphqlBaseOutput;

/** Runtime validation tells `null` from `undefined`; the SDL has one nullable marker. */
export type GraphqlNullableOutput = {
  kind: 'nullable';
  readonly accepts: 'null' | 'undefined' | 'both';
  readonly inner: GraphqlBaseOutput;
};

export type GraphqlBaseOutput =
  | { kind: 'scalar'; readonly name: 'string' | 'number' | 'boolean' }
  /** A scalar read from a type's scalar brand. `ID` is the built-in scalar. */
  | { kind: 'graphqlScalar'; readonly name: string }
  | {
      kind: 'enum';
      readonly source: object;
      readonly name: string | undefined;
      readonly values: readonly string[];
    }
  | { kind: 'list'; readonly items: GraphqlOutput }
  | GraphqlObjectOutput
  | GraphqlUnionOutput
  /** A type defined elsewhere in the schema, referenced by name. */
  | { kind: 'ref'; readonly name: string };

export type GraphqlField = { readonly name: string; readonly type: GraphqlOutput };

/** `__typename` is runtime metadata for union resolution, not a GraphQL field. */
export type GraphqlTypenameTag = {
  readonly literal: string | undefined;
  readonly optional: boolean;
};

export type GraphqlObjectOutput = {
  kind: 'object';
  readonly name: string | undefined;
  /** Identity of the declaration: one source is one GraphQL object. */
  readonly source: object;
  readonly fields: readonly GraphqlField[];
  readonly typename: GraphqlTypenameTag | undefined;
};

export type GraphqlUnionMember = GraphqlObjectOutput & {
  readonly name: string;
};

export type GraphqlUnionOutput = {
  kind: 'union';
  readonly source: object;
  readonly name: string | undefined;
  readonly members: readonly GraphqlUnionMember[];
};
