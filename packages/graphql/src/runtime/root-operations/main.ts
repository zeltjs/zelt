import type { GraphQLObjectType, GraphQLSchema } from 'graphql';
import {
  assertValidSchema,
  buildSchema,
  getNamedType,
  isAbstractType,
  isObjectType,
} from 'graphql';
import type { Invocation } from '../invocation/main';
import { declaresThenField } from '../invocation/main';
import type { GraphqlRuntimeManifest } from '../prebuilt/manifest.types';

// Root resolvers are installed on the type, so reusing it below the root
// would let a query invoke mutation methods outside mutation execution.
/** @throws {Error} */
const validateRootPositions = (schema: GraphQLSchema): void => {
  const roots = [schema.getQueryType(), schema.getMutationType()].filter(isObjectType);
  for (const owner of Object.values(schema.getTypeMap()).filter(isObjectType)) {
    for (const field of Object.values(owner.getFields())) {
      const output = getNamedType(field.type);
      const root = roots.find(
        (candidate) =>
          candidate === output || (isAbstractType(output) && schema.isSubType(output, candidate)),
      );
      if (root) throw new Error(`${owner.name}.${field.name} cannot return root type ${root.name}`);
    }
  }
};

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
  validateRootPositions(schema);
  return schema;
};

/** @throws {Error} */
const matchBindings = (
  root: string,
  fields: ReturnType<GraphQLObjectType['getFields']>,
  bindings: Readonly<Record<string, Invocation>>,
  context: string,
  objectFields: GraphqlRuntimeManifest['objectFields'],
): void => {
  const remaining = new Map(Object.entries(fields));
  for (const [key, binding] of Object.entries(bindings)) {
    const field = remaining.get(key);
    if (!field) throw new Error(`${context} unexpected resolver binding for ${root}.${key}`);
    if (objectFields !== 'data' && !binding.resultMode && declaresThenField(field.type))
      throw new Error(`Ambiguous GraphQL result for ${root}.${key}; rebuild the endpoint`);
    remaining.delete(key);
  }
  for (const key of remaining.keys())
    throw new Error(`${context} resolver binding missing for ${root}.${key}`);
};

/** @throws {Error} */
export const validateRootBindings = (
  schema: GraphQLSchema,
  { bindings, objectFields }: Pick<GraphqlRuntimeManifest, 'bindings' | 'objectFields'>,
  context = 'GraphQL',
): void => {
  for (const [root, type] of [
    ['Query', schema.getQueryType()],
    ['Mutation', schema.getMutationType()],
  ] as const) {
    matchBindings(root, type?.getFields() ?? {}, bindings[root] ?? {}, context, objectFields);
  }
};
