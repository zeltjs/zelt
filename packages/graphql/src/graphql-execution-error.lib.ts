import type { GraphQLFieldResolver, GraphQLOutputType, GraphQLSchema } from 'graphql';
import {
  GraphQLError,
  getNullableType,
  isIntrospectionType,
  isListType,
  isObjectType,
} from 'graphql';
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

const toCallbackFailure = (error: unknown): Error => {
  if (error instanceof GraphqlCallbackFailure || error instanceof PublicGraphqlError) return error;
  return findGraphqlArgsRejection(error) ?? new GraphqlCallbackFailure(toError(error));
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

const mapResolvedValue = (value: unknown, map: (value: unknown) => unknown): unknown =>
  isThenable(value) ? Promise.resolve(value).then(map) : map(value);

const mapIteration = (step: unknown, mapItem: (value: unknown) => unknown): unknown => {
  if (step === null || (typeof step !== 'object' && typeof step !== 'function')) return step;
  if (Reflect.get(step, 'done')) return step;
  return { done: false, value: mapItem(Reflect.get(step, 'value')) };
};

const mapIterator = (iterator: unknown, mapItem: (value: unknown) => unknown): unknown => {
  if (iterator === null || (typeof iterator !== 'object' && typeof iterator !== 'function')) {
    return iterator;
  }
  const next: unknown = Reflect.get(iterator, 'next');
  if (typeof next !== 'function') return iterator;
  return {
    next: guardGraphqlCallback((...args: unknown[]) =>
      mapResolvedValue(Reflect.apply(next, iterator, args), (step) => mapIteration(step, mapItem)),
    ),
    return: (...args: unknown[]): unknown => {
      const close: unknown = Reflect.get(iterator, 'return');
      return typeof close === 'function'
        ? Reflect.apply(close, iterator, args)
        : { done: true, value: undefined };
    },
  };
};

// Keep iteration lazy so graphql-js controls when it reads items and assigns their paths.
const mapListItems = (value: unknown, mapItem: (value: unknown) => unknown): unknown => {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;

  const asyncIterator: unknown = Reflect.get(value, Symbol.asyncIterator);
  if (typeof asyncIterator === 'function') {
    return {
      [Symbol.asyncIterator]: guardGraphqlCallback((): unknown =>
        mapIterator(Reflect.apply(asyncIterator, value, []), mapItem),
      ),
    };
  }

  const iterator: unknown = Reflect.get(value, Symbol.iterator);
  if (typeof value !== 'object' || typeof iterator !== 'function') return value;
  return {
    [Symbol.iterator]: guardGraphqlCallback((): unknown =>
      mapIterator(Reflect.apply(iterator, value, []), mapItem),
    ),
  };
};

const prepareFieldValue = (value: unknown, type: GraphQLOutputType): unknown => {
  if (value instanceof Error) return toCallbackFailure(value);
  const list = getNullableType(type);
  if (!isListType(list)) return value;
  const prepareItem = guardGraphqlCallback((item: unknown) =>
    mapResolvedValue(item, (resolved) => prepareFieldValue(resolved, list.ofType)),
  );
  return mapListItems(value, prepareItem);
};

export const guardGraphqlFieldResolver = (
  resolve: GraphQLFieldResolver<unknown, unknown>,
): GraphQLFieldResolver<unknown, unknown> =>
  guardGraphqlCallback((source, args, context, info) =>
    mapResolvedValue(resolve(source, args, context, info), (value) =>
      prepareFieldValue(value, info.returnType),
    ),
  );

export const guardGraphqlSchemaFields = (schema: GraphQLSchema): void => {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || isIntrospectionType(type)) continue;
    for (const field of Object.values(type.getFields())) {
      if (field.resolve) field.resolve = guardGraphqlFieldResolver(field.resolve);
    }
  }
};

export const getGraphqlCallbackError = (error: GraphQLError): Error | undefined =>
  error.originalError instanceof GraphqlCallbackFailure ? error.originalError.failure : undefined;

export const getGraphqlArgsRejection = (
  error: GraphQLError,
): GraphqlArgsValidationError | undefined => findGraphqlArgsRejection(error.originalError);
