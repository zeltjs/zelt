import type { GraphqlArgsSchemaRef } from '../arguments/main';
import type { GraphqlOutput } from '../output/output.types';

export type MethodTypeNames = {
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
  readonly returnType: GraphqlOutput | undefined;
};
