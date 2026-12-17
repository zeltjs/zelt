import type { GraphqlSchemaAdapter } from './arguments/codegen';
import type { GqlSchemaResolver } from './arguments/main';
export type GenerateSdlOptions = {
  readonly tsconfig?: string;
  readonly schemaAdapter?: GraphqlSchemaAdapter;
  readonly schemaResolver?: GqlSchemaResolver;
  readonly scalarResolver?: GqlSchemaResolver;
};
