import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { generateGraphqlRuntimeForResolvers } from '../codegen';
import type { GenerateSdlOptions } from '../options.types';
/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSdlForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<string> => {
  const result = await generateGraphqlRuntimeForResolvers(resolvers, options);
  return result.schemaSdl;
};
