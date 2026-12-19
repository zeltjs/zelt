import type { GraphqlTypenameTag } from '../../../runtime/union/main';
import type { Value } from '../../../runtime/value/main';

export type GraphqlOutput = Value<GraphqlBaseOutput>;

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
  | { kind: 'modelRef'; readonly target: import('typescript').Type; readonly name: string }
  | GraphqlObjectOutput
  | GraphqlUnionOutput
  /** A type defined elsewhere in the schema, referenced by name. */
  | { kind: 'ref'; readonly name: string };

export type GraphqlField = { readonly name: string; readonly type: GraphqlOutput };

export type GraphqlObjectOutput = {
  kind: 'object';
  readonly name: string | undefined;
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
