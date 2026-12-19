import type { GraphqlOperationKind } from '../../../authoring/graphql.decorator';
export type TypeCheckBinding = {
  readonly site: import('../output/main').Site;
  readonly resolver: string;
  readonly method: string;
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
  readonly returnType: import('typescript').Type;
  readonly signature: import('typescript').Signature;
  readonly declaration: import('typescript').MethodDeclaration;
  readonly hasArgs: boolean;
};
