import type { CapturedContext, LoggerService, RequestAccessor } from '@zeltjs/core';
import { response } from '@zeltjs/core';
import { GraphQLError } from 'graphql';
import { createHandler } from 'graphql-http';
import { match, P } from 'ts-pattern';
import { GRAPHQL_ARGS_VALIDATION_FAILED } from './args.lib';
import {
  getGraphqlArgsRejection,
  getGraphqlCallbackError,
  getPublicGraphqlError,
} from './graphql-execution-error.lib';
import type { GraphqlExecution } from './graphql-runtime.lib';

// graphql-http owns protocol decisions; this adapter only translates Zelt I/O.
/**
 * @throws {Error} from graphql-http.lib.ts:anonymous_L11
 */
const httpStatus = (status: number) =>
  match(status)
    .with(P.union(200, 400, 405, 406, 415, 500), (known) => known)
    .otherwise(() => {
      throw new Error(`Unsupported GraphQL HTTP response status: ${status}`);
    });

/** @throws {Error} from graphql-http.lib.ts:httpStatus */
const operationStatus = (
  status: number,
  contentType: string | undefined,
  requestError: boolean,
) => {
  if (
    requestError &&
    status === 200 &&
    contentType?.startsWith('application/graphql-response+json')
  ) {
    return 400;
  }
  return httpStatus(status);
};

const toPublicError = (
  error: GraphQLError,
  message: string,
  extensions: Readonly<Record<string, unknown>>,
): GraphQLError =>
  new GraphQLError(message, {
    nodes: error.nodes ?? null,
    source: error.source ?? null,
    positions: error.positions ?? null,
    path: error.path ?? null,
    extensions,
  });

const publicFieldError = (error: GraphQLError, logger: LoggerService): GraphQLError => {
  const publicError = getPublicGraphqlError(error);
  if (publicError) return toPublicError(error, publicError.message, { code: publicError.code });

  const validation = getGraphqlArgsRejection(error);
  if (validation) {
    const issues = validation.issues.map(({ message, path }) => ({
      message,
      path: path?.flatMap((segment) => {
        const key = typeof segment === 'object' ? segment.key : segment;
        return typeof key === 'string' || typeof key === 'number' ? [key] : [];
      }),
    }));
    return toPublicError(error, validation.message, {
      code: GRAPHQL_ARGS_VALIDATION_FAILED,
      issues,
    });
  }

  const cause = getGraphqlCallbackError(error) ?? error.originalError ?? error;
  logger.error('GraphQL field execution failed', {
    path: error.path,
    error: { name: cause.name, message: cause.message, stack: cause.stack },
  });
  return toPublicError(error, 'internal server error', { code: 'INTERNAL_ERROR' });
};

/** @throws {Error} from the first failed callback in the execution result. */
const rethrowFirstCallbackError = (errors: readonly GraphQLError[]): void => {
  for (const error of errors) {
    const cause = getGraphqlCallbackError(error);
    if (cause) throw cause;
  }
};

/**
 * @throws {Error} from graphql-http.lib.ts:anonymous_L11
 * @throws {TypeError} from response.lib.ts:assertStatus
 */
export const handleGraphqlHttpRequest = async (options: {
  readonly request: RequestAccessor;
  readonly captured: CapturedContext;
  readonly execution: GraphqlExecution;
  readonly logger: LoggerService;
  readonly rethrowResolverErrors: boolean;
}) => {
  const { request, captured, execution, logger, rethrowResolverErrors } = options;
  let requestError = false;
  const handler = createHandler({
    schema: execution.schema,
    execute: async (args) => {
      const result = await execution.execute(args, captured);
      const executionErrors = result.errors;
      requestError = result.data === undefined && Boolean(executionErrors?.length);
      if (!executionErrors?.length || requestError) return result;
      if (rethrowResolverErrors) rethrowFirstCallbackError(executionErrors);
      const errors = captured.run(() =>
        executionErrors.map((error) => (error.path ? publicFieldError(error, logger) : error)),
      );
      return { ...result, errors };
    },
    validationRules: execution.validationRules,
  });
  const [body, init] = await handler({
    method: request.method(),
    url: request.url(),
    headers: { get: (name) => request.header(name) ?? null },
    body: () => request.bodyRaw(),
    raw: request,
    context: undefined,
  });
  let reply = response().status(
    operationStatus(init.status, init.headers?.['content-type'], requestError),
  );
  for (const [name, value] of Object.entries(init.headers ?? {})) {
    reply = reply.header(name, value);
  }
  return body === null ? reply.empty() : reply.body(body);
};
