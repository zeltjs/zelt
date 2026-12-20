import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { inspectDeclarations } from '../../inspection/main';
import { hasGraphqlArgsCall } from '../arguments/main';
import type { ModelResolverInput } from '../model/resolver.types';
import type { GenerateSdlOptions } from '../options.types';
import { getMethodTypeNames } from './method.lib';
import type { MethodTypeNames } from './method.types';

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const inspectResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions,
): Promise<readonly ModelResolverInput[]> => {
  const classes = await inspectDeclarations(resolvers, { ...options, expandStrategy: 'always' });
  return classes.map((input) => ({
    ...input,
    hasArgs: (method) => hasGraphqlArgsCall(method, method.getSourceFile(), input.ts),
  }));
};
/** @throws {Error} */
export const readMethodTypes = async (input: ModelResolverInput, options: GenerateSdlOptions) => {
  const result = new Map<string, MethodTypeNames>();
  for (const method of input.metadata.methods) {
    if (typeof method.name !== 'string') continue;
    result.set(
      method.name,
      await getMethodTypeNames(
        input.classNode,
        method.name,
        input.checker,
        input.ts,
        method.returnType,
        options,
      ),
    );
  }
  return result;
};
