import type { GraphQLSchema } from 'graphql';
import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import type { GraphqlRuntimeManifest } from '../../../runtime/prebuilt/manifest.types';
import { validateRootBindings } from '../../../runtime/root-operations/main';
import { addRuntimeBinding } from '../../bindings/main';
import { inspectClasses } from '../../inspection/main';

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const bindRootOperations = async (
  schema: GraphQLSchema,
  resolvers: readonly GraphqlResolverClass[],
  options: { readonly tsconfig?: string },
) => {
  const classes = await inspectClasses(resolvers, options);
  const operations = classes.flatMap(({ methods, sourceFile }) =>
    methods.map(({ kind, fieldName, invocation }) => {
      if (kind !== 'query' && kind !== 'mutation') {
        const decorator = kind.charAt(0).toUpperCase() + kind.slice(1);
        throw new Error(`Schema-first does not support @${decorator}()`);
      }
      return {
        root: kind === 'query' ? 'Query' : 'Mutation',
        fieldName,
        invocation,
        sourceFile,
      } as const;
    }),
  );
  const bindings: GraphqlRuntimeManifest['bindings'] = {};
  for (const { root, fieldName, invocation } of operations)
    addRuntimeBinding(bindings, root, fieldName, invocation);
  validateRootBindings(schema, { bindings }, 'Schema-first');
  return { bindings, operations };
};
