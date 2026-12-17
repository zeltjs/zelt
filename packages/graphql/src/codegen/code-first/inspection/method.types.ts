import type { GraphqlArgsSchemaRef } from '../arguments/main';
import type { GraphqlOutputTypeInfo } from '../output/codegen';

export type MethodTypeNames = {
  readonly returnTypeName: string | undefined;
  readonly parentTypeName: string | undefined;
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
  readonly returnType: GraphqlOutputTypeInfo | undefined;
};
