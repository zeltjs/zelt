import type { ClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { GraphqlOperationKind } from '../../../authoring/graphql.decorator';
export type ModelResolverInput = {
  readonly hasArgs: (method: import('typescript').MethodDeclaration) => boolean;
  readonly resolver: string;
  readonly metadata: ClassMetadata;
  readonly classNode: import('typescript').ClassDeclaration;
  readonly checker: import('typescript').TypeChecker;
  readonly ts: typeof import('typescript');
};
/** A decorated resolver method as it exists at runtime, with the declaration that types it. */
export type ModelMethod = {
  readonly resolver: string;
  readonly name: string;
  readonly kind: GraphqlOperationKind;
  readonly fieldName: string;
  readonly signature: import('typescript').Signature | undefined;
  readonly declaration: import('typescript').MethodDeclaration;
  readonly hasArgs: boolean;
};
