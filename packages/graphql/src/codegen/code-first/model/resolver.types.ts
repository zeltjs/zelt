import type { GraphqlOperationKind } from '../../../authoring/graphql.decorator';
import type { GraphqlModelBinding } from '../../../runtime/model.types';
export type TypeCheckBinding = {
  readonly target: import('typescript').Type;
  readonly invocation: GraphqlModelBinding;
};
export type ModelResolverInput = {
  readonly typeChecks: readonly TypeCheckBinding[];
  readonly resolver: string;
  readonly methods: readonly ModelMethod[];
  readonly checker: import('typescript').TypeChecker;
  readonly ts: typeof import('typescript');
};
/** A decorated resolver method as it exists at runtime, with the declaration that types it. */
export type ModelMethod = {
  readonly resolver: string;
  readonly name: string;
  readonly kind: GraphqlOperationKind;
  readonly fieldName: string;
  readonly invocation: GraphqlModelBinding;
  readonly returnType: import('typescript').Type;
  readonly signature: import('typescript').Signature;
  readonly declaration: import('typescript').MethodDeclaration;
  readonly hasArgs: boolean;
};
