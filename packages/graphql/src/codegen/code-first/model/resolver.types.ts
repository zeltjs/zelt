import type { GraphqlOperationKind } from '../../../authoring/graphql.decorator';
/** A decorated resolver method as it exists at runtime, with the declaration that types it. */
export type ModelMethod = {
  readonly resolver: string;
  readonly name: string;
  readonly kind: GraphqlOperationKind;
  readonly fieldName: string;
  readonly declaration: import('typescript').MethodDeclaration;
  readonly hasArgs: boolean;
};
