import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { inspectClasses } from '../../inspection/main';
import type { GenerateSdlOptions } from '../options.types';
import type { ResolverInput } from '../resolver.types';

export { getMethodTypeNames } from './method.lib';

import { readOperations } from './operations.lib';

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const inspectResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions,
): Promise<readonly ResolverInput[]> => {
  const classes = await inspectClasses(resolvers, options);
  return classes.map(readOperations);
};
export { bindTypeChecks } from './type-check.lib';
