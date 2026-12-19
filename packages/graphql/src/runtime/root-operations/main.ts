import type { GraphQLSchema } from 'graphql';
import { assertValidSchema, buildSchema } from 'graphql';
import type { GraphqlRuntimeManifest } from '../prebuilt/manifest.types';

/** @throws {Error} */
export const readOperationSchema = (sdl: string): GraphQLSchema => {
  const schema = buildSchema(sdl);
  assertValidSchema(schema);
  if (schema.getSubscriptionType()) throw new Error('GraphQL subscriptions are not supported');
  if (
    schema.getQueryType()?.name !== 'Query' ||
    (schema.getMutationType() ?? undefined) !== schema.getType('Mutation')
  ) {
    throw new Error('GraphQL root types must use the names Query and Mutation');
  }
  return schema;
};

/** @throws {Error} */
const matchBindings = (
  root: string,
  fields: readonly string[],
  keys: readonly string[],
  context: string,
): void => {
  const remaining = new Set(fields);
  for (const key of keys) {
    if (!remaining.delete(key))
      throw new Error(`${context} unexpected resolver binding for ${root}.${key}`);
  }
  for (const field of remaining)
    throw new Error(`${context} resolver binding missing for ${root}.${field}`);
};

const fieldNames = (type: ReturnType<GraphQLSchema['getQueryType']>) =>
  Object.keys(type?.getFields() ?? {});

/** @throws {Error} */
export const validateRootBindings = (
  schema: GraphQLSchema,
  { bindings, modelFields }: Pick<GraphqlRuntimeManifest, 'bindings' | 'modelFields'>,
  context = 'GraphQL',
): void => {
  matchBindings(
    'Query',
    fieldNames(schema.getQueryType()),
    [...Object.keys(bindings.Query ?? {}), ...Object.keys(modelFields?.['Query'] ?? {})],
    context,
  );
  matchBindings(
    'Mutation',
    fieldNames(schema.getMutationType()),
    Object.keys(bindings.Mutation ?? {}),
    context,
  );
};
