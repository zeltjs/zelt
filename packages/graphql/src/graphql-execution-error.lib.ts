import { GraphQLError } from 'graphql';
import type { GraphqlArgsValidationError } from './args.lib';
import { findGraphqlArgsRejection, isThenable } from './args.lib';

class PublicGraphqlError extends GraphQLError {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message, { extensions: { code } });
  }
}

export const graphqlError = (options: {
  readonly code: string;
  readonly message: string;
}): GraphQLError => new PublicGraphqlError(options.code, options.message);

export const getPublicGraphqlError = (error: GraphQLError): PublicGraphqlError | undefined =>
  error.originalError instanceof PublicGraphqlError ? error.originalError : undefined;

// The wrapper carries no path or extensions, so graphql-js locates it as a fresh
// field error and the callback's own GraphQLError data never reaches the response.
class GraphqlCallbackFailure extends Error {
  constructor(readonly failure: Error) {
    super('GraphQL callback failed', { cause: failure });
    this.name = 'GraphqlCallbackFailure';
  }
}

export type GraphqlCallbackGuard = <Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
) => (...args: Args) => Result;

const toError = (value: unknown): Error =>
  value instanceof Error
    ? value
    : new Error('GraphQL callback threw a non-Error value', { cause: value });

const toCallbackFailure = (error: unknown): unknown => {
  if (
    error instanceof GraphqlCallbackFailure ||
    error instanceof PublicGraphqlError ||
    findGraphqlArgsRejection(error)
  ) {
    return error;
  }
  return new GraphqlCallbackFailure(toError(error));
};

function guardGraphqlCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result;
function guardGraphqlCallback(callback: (...args: unknown[]) => unknown) {
  return (...args: unknown[]): unknown => {
    try {
      const result = callback(...args);
      if (!isThenable(result)) return result;
      return Promise.resolve(result).then(undefined, (error: unknown) => {
        throw toCallbackFailure(error);
      });
    } catch (error) {
      throw toCallbackFailure(error);
    }
  };
}

const passThroughGraphqlCallback: GraphqlCallbackGuard = (callback) => callback;

export const selectGraphqlCallbackGuard = (captureCallbackErrors: boolean): GraphqlCallbackGuard =>
  captureCallbackErrors ? guardGraphqlCallback : passThroughGraphqlCallback;

export const getGraphqlCallbackError = (error: GraphQLError): Error | undefined =>
  error.originalError instanceof GraphqlCallbackFailure ? error.originalError.failure : undefined;

export const getGraphqlArgsRejection = (
  error: GraphQLError,
): GraphqlArgsValidationError | undefined => findGraphqlArgsRejection(error.originalError);
