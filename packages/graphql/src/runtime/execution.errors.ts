import type {
  ExecutionResult,
  GraphQLFieldResolver,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLSchema,
} from 'graphql';
import {
  GraphQLError,
  getNullableType,
  isIntrospectionType,
  isListType,
  isObjectType,
  Kind,
  responsePathAsArray,
} from 'graphql';
import type { GraphqlArgsValidationError } from '../authoring/arguments/main';
import { findGraphqlArgsRejection, isThenable } from '../authoring/arguments/main';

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

/** @throws {(error: unknown) => Error} */
const rethrowCallbackFailure = (error: unknown): never => {
  throw toCallbackFailure(error);
};

const guardGraphqlCallback =
  <Args extends unknown[], Result>(
    callback: (...args: Args) => Result,
  ): ((...args: Args) => Result) =>
  (...args) => {
    try {
      return callback(...args);
    } catch (error) {
      return rethrowCallbackFailure(error);
    }
  };

const passThroughGraphqlCallback: GraphqlCallbackGuard = (callback) => callback;

export const selectGraphqlCallbackGuard = (captureCallbackErrors: boolean): GraphqlCallbackGuard =>
  captureCallbackErrors ? guardGraphqlCallback : passThroughGraphqlCallback;

export const guardGraphqlScalarOutput = (
  serialize: (value: unknown) => unknown,
): ((value: unknown) => unknown) =>
  guardGraphqlCallback((value) => {
    const result = serialize(value);
    // graphql-js awaits native promises at value completion but accepts thenable objects as scalar data.
    return result instanceof Promise ? result.catch(rethrowCallbackFailure) : result;
  });

const mapResolvedValue = (value: unknown, map: (value: unknown) => unknown): unknown =>
  isThenable(value) ? Promise.resolve(value).then(map).catch(rethrowCallbackFailure) : map(value);

// A synchronous throw from next() fails the whole list; a rejected item fails only
// that item, which is what a failure confined to one item means.
const mapItemOrReject = (item: unknown, mapItem: (value: unknown) => unknown): unknown => {
  try {
    return mapItem(item);
  } catch (error) {
    return Promise.resolve().then(() => {
      throw error;
    });
  }
};

export const completeListItem = (read: () => unknown): unknown => {
  try {
    return read();
  } catch (error) {
    return toError(error);
  }
};

const mapIteration = (step: unknown, mapItem: (value: unknown) => unknown): unknown => {
  if (step === null || (typeof step !== 'object' && typeof step !== 'function')) return step;
  if (Reflect.get(step, 'done')) return { done: true };
  return { done: false, value: mapItemOrReject(Reflect.get(step, 'value'), mapItem) };
};

const mapIterator = (
  iterator: unknown,
  mapItem: (value: unknown) => unknown,
  protocol: 'sync' | 'async',
): unknown => {
  if (iterator === null || (typeof iterator !== 'object' && typeof iterator !== 'function')) {
    return iterator;
  }
  const next: unknown = Reflect.get(iterator, 'next');
  if (typeof next !== 'function') return iterator;
  const readNext = (...args: unknown[]): unknown => Reflect.apply(next, iterator, args);
  return {
    next:
      protocol === 'sync'
        ? guardGraphqlCallback((...args: unknown[]) => mapIteration(readNext(...args), mapItem))
        : guardGraphqlCallback((...args: unknown[]) =>
            Promise.resolve(readNext(...args))
              .then((step) => mapIteration(step, mapItem))
              .catch(rethrowCallbackFailure),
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
        mapIterator(Reflect.apply(asyncIterator, value, []), mapItem, 'async'),
      ),
    };
  }

  const iterator: unknown = Reflect.get(value, Symbol.iterator);
  if (typeof value !== 'object' || typeof iterator !== 'function') return value;
  return {
    [Symbol.iterator]: guardGraphqlCallback((): unknown =>
      mapIterator(Reflect.apply(iterator, value, []), mapItem, 'sync'),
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

const pathKey = (path: readonly (string | number)[]): string => JSON.stringify(path);

const hasArguments = (nodes: GraphQLError['nodes']): boolean =>
  nodes?.some((node) => node.kind === Kind.FIELD && (node.arguments?.length ?? 0) > 0) === true;

// graphql-js coerces field arguments before calling the resolver and raises a
// coercion failure as an unmarked GraphQLError on the field path. Recording which
// argument-bearing fields reached their resolver is what separates that input
// error from a GraphQLError raised while completing the resolver's result.
type GraphqlFieldInvocations = {
  readonly record: (info: GraphQLResolveInfo) => void;
  readonly reached: (path: readonly (string | number)[]) => boolean;
};

const createGraphqlFieldInvocations = (): GraphqlFieldInvocations => {
  const reachedPaths = new Set<string>();
  return {
    record: (info) => {
      if (hasArguments(info.fieldNodes)) reachedPaths.add(pathKey(responsePathAsArray(info.path)));
    },
    reached: (path) => reachedPaths.has(pathKey(path)),
  };
};

export type GraphqlInvocationLookup = (context: unknown) => GraphqlFieldInvocations | undefined;

export const guardGraphqlFieldResolver = (
  resolve: GraphQLFieldResolver<unknown, unknown>,
  invocations: GraphqlInvocationLookup,
): GraphQLFieldResolver<unknown, unknown> =>
  guardGraphqlCallback((source, args, context, info) => {
    invocations(context)?.record(info);
    return mapResolvedValue(resolve(source, args, context, info), (value) =>
      prepareFieldValue(value, info.returnType),
    );
  });

export const guardGraphqlSchemaFields = (
  schema: GraphQLSchema,
  invocations: GraphqlInvocationLookup,
): void => {
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || isIntrospectionType(type)) continue;
    for (const field of Object.values(type.getFields())) {
      if (field.resolve) field.resolve = guardGraphqlFieldResolver(field.resolve, invocations);
    }
  }
};

class GraphqlArgumentInputError extends Error {
  constructor(readonly error: GraphQLError) {
    super(error.message, { cause: error });
    this.name = 'GraphqlArgumentInputError';
  }
}

// Coercion failures of field and directive arguments point at the offending value
// node, while completion failures always point at field nodes. A field argument
// with no value node is reported on the field itself, so only a field that never
// reached its resolver can have failed that way.
const isArgumentInputError = (error: GraphQLError, invocations: GraphqlFieldInvocations) => {
  if (!(error.originalError instanceof GraphQLError)) return false;
  const nodes = error.nodes ?? [];
  if (nodes.some((node) => node.kind !== Kind.FIELD)) return true;
  const path = error.path;
  return (
    path !== undefined &&
    typeof path.at(-1) === 'string' &&
    hasArguments(nodes) &&
    !invocations.reached(path)
  );
};

const markGraphqlArgumentInputErrors = (
  errors: readonly GraphQLError[],
  invocations: GraphqlFieldInvocations,
): readonly GraphQLError[] =>
  errors.map((error) =>
    isArgumentInputError(error, invocations)
      ? new GraphQLError(error.message, {
          nodes: error.nodes ?? null,
          source: error.source ?? null,
          positions: error.positions ?? null,
          path: error.path ?? null,
          originalError: new GraphqlArgumentInputError(error),
          extensions: error.extensions,
        })
      : error,
  );

export type GraphqlInvocationTracker = {
  readonly lookup: GraphqlInvocationLookup;
  readonly track: (context: object) => (result: ExecutionResult) => ExecutionResult;
};

const untracked = (result: ExecutionResult): ExecutionResult => result;

export const createGraphqlInvocationTracker = (enabled: boolean): GraphqlInvocationTracker => {
  const byContext = new WeakMap<object, GraphqlFieldInvocations>();
  return {
    lookup: (context) =>
      typeof context === 'object' && context !== null ? byContext.get(context) : undefined,
    track: (context) => {
      if (!enabled) return untracked;
      const invocations = createGraphqlFieldInvocations();
      byContext.set(context, invocations);
      return (result) =>
        result.errors?.length
          ? { ...result, errors: markGraphqlArgumentInputErrors(result.errors, invocations) }
          : result;
    },
  };
};

export const getGraphqlArgumentInputError = (error: GraphQLError): GraphQLError | undefined =>
  error.originalError instanceof GraphqlArgumentInputError ? error.originalError.error : undefined;

export const getGraphqlCallbackError = (error: GraphQLError): Error | undefined =>
  error.originalError instanceof GraphqlCallbackFailure ? error.originalError.failure : undefined;

export const getGraphqlArgsRejection = (
  error: GraphQLError,
): GraphqlArgsValidationError | undefined => findGraphqlArgsRejection(error.originalError);
