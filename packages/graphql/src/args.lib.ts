import type { StandardSchemaV1 } from '@standard-schema/spec';
import { createContextStorage } from '@zeltjs/core';

export type StandardSchemaIssue = StandardSchemaV1.Issue;

export const GRAPHQL_ARGS_VALIDATION_FAILED = 'GRAPHQL_ARGS_VALIDATION_FAILED';

export class GraphqlArgsValidationError extends Error {
  constructor(readonly issues: readonly StandardSchemaIssue[]) {
    super(`GraphQL args validation failed: ${issues.map((issue) => issue.message).join('; ')}`);
    this.name = 'GraphqlArgsValidationError';
  }
}

class GraphqlArgsRejection extends GraphqlArgsValidationError {}

export const findGraphqlArgsRejection = (value: unknown): GraphqlArgsValidationError | undefined =>
  value instanceof GraphqlArgsRejection ? value : undefined;

const graphqlArgsStorage =
  createContextStorage<Readonly<Record<string, unknown>>>('zelt:graphql:args');

export const isThenable = (value: unknown): boolean => {
  if (value === null) return false;
  const valueType = typeof value;
  if (valueType !== 'object' && valueType !== 'function') return false;
  return typeof Reflect.get(Object(value), 'then') === 'function';
};

export const runWithGraphqlArgs = <T>(args: Readonly<Record<string, unknown>>, fn: () => T): T =>
  graphqlArgsStorage.run(args, fn);

/** @throws {Error} */
const getGraphqlArgsContext = (): Readonly<Record<string, unknown>> => {
  const rawArgs = graphqlArgsStorage.get();
  if (rawArgs === undefined) {
    throw new Error(
      'args() requires a GraphQL args context; call it only as a resolver method default parameter.',
    );
  }
  return rawArgs;
};

/**
 * @internal Used by generated schema-first helpers.
 * Application code should use args(schema) in code-first mode or
 * Gql.Query.<field>.args() in schema-first mode.
 * @throws {Error}
 */
export const readGraphqlArgs = <Output extends Readonly<Record<string, unknown>>>(): Output =>
  narrowGraphqlArgs<Output>(getGraphqlArgsContext());

function narrowGraphqlArgs<Output>(args: Readonly<Record<string, unknown>>): Output;
function narrowGraphqlArgs(args: Readonly<Record<string, unknown>>): unknown {
  return args;
}

/**
 * @internal Used by generated schema-first helpers.
 * Application code should use args(schema) in code-first mode or
 * Gql.Query.<field>.args(schema) in schema-first mode.
 * @throws {GraphqlArgsValidationError | Error}
 */
export const validateGraphqlArgs = <Schema extends StandardSchemaV1>(
  schema: Schema,
): StandardSchemaV1.InferOutput<Schema> => {
  const rawArgs = getGraphqlArgsContext();

  const result = schema['~standard'].validate(rawArgs);
  if (result instanceof Promise || isThenable(result)) {
    throw new Error('args() does not support async validation schemas.');
  }
  if (result.issues) {
    throw new GraphqlArgsRejection(result.issues);
  }
  return result.value;
};

/** @throws {GraphqlArgsValidationError | Error} */
export const args = <Schema extends StandardSchemaV1>(
  schema: Schema,
): StandardSchemaV1.InferOutput<Schema> => validateGraphqlArgs(schema);
