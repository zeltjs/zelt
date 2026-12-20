import type { TypeReader } from '../../read/main';
import type { Invocation } from '../../runtime/invocation/main';
export type TypeCheckBinding = {
  readonly target: import('typescript').Type;
  readonly invocation: Invocation;
};
export type ResolverInput = TypeReader & {
  readonly typeChecks: readonly TypeCheckBinding[];
  readonly resolver: string;
  readonly metadata: import('@zeltjs/decorator-metadata/inspect').ClassMetadata;
  readonly classNode: import('typescript').ClassDeclaration;
  readonly roots: readonly RootMethod[];
  readonly modelMethods: readonly ModelMethod[];
};
/** A decorated resolver method as it exists at runtime, with the declaration that types it. */
type Method = {
  readonly resolver: string;
  readonly name: string;
  readonly fieldName: string;
  readonly invocation: Invocation;
  readonly returnType: import('typescript').Type;
  readonly signature: import('typescript').Signature;
  readonly declaration: import('typescript').MethodDeclaration;
};
export type RootMethod = Method & { readonly kind: 'query' | 'mutation' };
export type ModelMethod = Method & {
  readonly kind: 'resolveField' | 'relation' | 'resolveMultiField';
  readonly hasArgs: boolean;
};
