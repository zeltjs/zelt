import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import type { GraphqlRuntimeManifest } from '../../runtime/prebuilt/manifest.types';
import { bindRootOperations } from './operation/main';
import { readSchemaFirstSchema } from './schema/main';

type SchemaFirstRuntimeOptions = {
  readonly schemaSdl: string;
  readonly tsconfig?: string;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSchemaFirstGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: SchemaFirstRuntimeOptions,
): Promise<GraphqlRuntimeManifest> => {
  const schema = readSchemaFirstSchema(options.schemaSdl);
  const { bindings } = await bindRootOperations(schema, resolvers, options);
  return {
    schemaSdl: options.schemaSdl,
    bindings,
  };
};
