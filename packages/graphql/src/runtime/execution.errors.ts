import type {
  ASTNode,
  DocumentNode,
  ExecutionResult,
  GraphQLFieldResolver,
  GraphQLNamedType,
  GraphQLOutputType,
  GraphQLSchema,
} from 'graphql';
import {
  GraphQLError,
  getNullableType,
  isAbstractType,
  isIntrospectionType,
  isListType,
  isObjectType,
  isScalarType,
  isSpecifiedScalarType,
  visit,
} from 'graphql';
import type { GraphqlArgsValidationError } from '../authoring/arguments/main';
import { findGraphqlArgsRejection, isThenable } from '../authoring/arguments/main';
import { observeNativePromise } from './invocation/main';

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

const guardOutputCallback = <Args extends unknown[], T>(callback: (...args: Args) => T) =>
  guardGraphqlCallback((...args: Args) => {
    const result = callback(...args);
    // Scalar data can itself have a then property.
    return observeNativePromise(result)
      ? Promise.resolve(result).catch(rethrowCallbackFailure)
      : result;
  });

const mapResolvedValue = (value: unknown, map: (value: unknown) => unknown): unknown =>
  isThenable(value) ? Promise.resolve(value).then(map).catch(rethrowCallbackFailure) : map(value);

// graphql-js locates an Error at its item index. A rejected promise could go
// unobserved if execution stops before reaching this part of the list.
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
  const item: unknown = Reflect.get(step, 'value');
  return { done: false, value: completeListItem(() => mapItem(item)) };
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
  const output = getNullableType(type);
  // Built-in scalars are shared across schemas. Run object coercion hooks inside
  // this field's guard without changing the shared GraphQL.js scalar.
  if (
    value !== null &&
    typeof value === 'object' &&
    isScalarType(output) &&
    isSpecifiedScalarType(output)
  )
    return output.coerceOutputValue(value);
  if (!isListType(output)) return value;
  const prepareItem = guardGraphqlCallback((item: unknown) =>
    mapResolvedValue(item, (resolved) => prepareFieldValue(resolved, output.ofType)),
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

const guardOutputType = (type: GraphQLNamedType): void => {
  if (isAbstractType(type) && type.resolveType)
    type.resolveType = guardOutputCallback(type.resolveType);
  if (isScalarType(type) && !isSpecifiedScalarType(type))
    type.coerceOutputValue = guardOutputCallback(type.coerceOutputValue);
};
export const guardGraphqlSchemaCallbacks = (schema: GraphQLSchema): void => {
  for (const type of Object.values(schema.getTypeMap())) {
    if (isIntrospectionType(type)) continue;
    guardOutputType(type);
    if (!isObjectType(type)) continue;
    for (const field of Object.values(type.getFields())) {
      if (field.resolve) field.resolve = guardGraphqlFieldResolver(field.resolve);
    }
  }
};

class GraphqlArgumentInputError extends Error {
  constructor(readonly error: GraphQLError) {
    super(error.message, { cause: error });
    this.name = 'GraphqlArgumentInputError';
  }
}

// Only input nodes from the executed document establish argument provenance.
// locatedError can also attach field nodes to unrelated output failures.
export const markGraphqlArgumentInputErrors = (
  result: ExecutionResult,
  document: DocumentNode,
): ExecutionResult => {
  if (!result.errors?.length) return result;
  const inputs = new Set<ASTNode>();
  visit(document, {
    Argument(argument) {
      visit(argument.value, {
        enter(node) {
          inputs.add(node);
        },
      });
    },
  });
  return {
    ...result,
    errors: result.errors.map((error) => {
      if (!(error.originalError instanceof GraphQLError)) return error;
      const nodes = error.originalError.nodes;
      if (!nodes?.length || !nodes.every((node) => inputs.has(node))) return error;
      return new GraphQLError(error.message, {
        nodes,
        path: error.path ?? null,
        originalError: new GraphqlArgumentInputError(error),
        extensions: error.extensions,
      });
    }),
  };
};

export const getGraphqlArgumentInputError = (error: GraphQLError): GraphQLError | undefined =>
  error.originalError instanceof GraphqlArgumentInputError ? error.originalError.error : undefined;

export const getGraphqlCallbackError = (error: GraphQLError): Error | undefined =>
  error.originalError instanceof GraphqlCallbackFailure ? error.originalError.failure : undefined;

export const getGraphqlArgsRejection = (
  error: GraphQLError,
): GraphqlArgsValidationError | undefined => findGraphqlArgsRejection(error.originalError);
