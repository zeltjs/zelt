import type { CapturedContext, LoggerService, RequestAccessor } from '@zeltjs/core';
import { response } from '@zeltjs/core';
import { GraphQLError } from 'graphql';
import type { ParseRequestParams } from 'graphql-http';
import { createHandler, parseRequestParams } from 'graphql-http';
import { isMatching, match, P } from 'ts-pattern';
import { GRAPHQL_ARGS_VALIDATION_FAILED } from '../../authoring/arguments/main';
import type { GraphqlExecution } from '../execution/main';
import {
  getGraphqlArgsRejection,
  getGraphqlArgumentInputError,
  getGraphqlCallbackError,
  getPublicGraphqlError,
} from '../execution.errors';

// graphql-http owns protocol decisions; this adapter only translates Zelt I/O.
/**
 * @throws {Error} from handler.lib.ts:anonymous_L11
 */
const httpStatus = (status: number) =>
  match(status)
    .with(P.union(200, 400, 405, 406, 415, 500), (known) => known)
    .otherwise(() => {
      throw new Error(`Unsupported GraphQL HTTP response status: ${status}`);
    });

/** @throws {Error} from handler.lib.ts:httpStatus */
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

export type GraphqlInternalErrorMode = 'mask' | 'rethrow';

// Public: the client caused it (input) or the application chose to tell it.
// Internal: everything else, including results that break the schema contract.
type ClassifiedFieldError =
  | { kind: 'public'; readonly error: GraphQLError }
  | { kind: 'internal'; readonly error: GraphQLError; readonly cause: Error };

const classifyFieldError = (error: GraphQLError): ClassifiedFieldError => {
  const publicError = getPublicGraphqlError(error);
  if (publicError) {
    return {
      kind: 'public',
      error: toPublicError(error, publicError.message, { code: publicError.code }),
    };
  }

  const validation = getGraphqlArgsRejection(error);
  if (validation) {
    const issues = validation.issues.map(({ message, path }) => ({
      message,
      path: path?.flatMap((segment) => {
        const key = typeof segment === 'object' ? segment.key : segment;
        return typeof key === 'string' || typeof key === 'number' ? [key] : [];
      }),
    }));
    return {
      kind: 'public',
      error: toPublicError(error, validation.message, {
        code: GRAPHQL_ARGS_VALIDATION_FAILED,
        issues,
      }),
    };
  }

  const inputError = getGraphqlArgumentInputError(error);
  if (inputError) return { kind: 'public', error: toPublicError(error, inputError.message, {}) };

  return {
    kind: 'internal',
    error,
    cause: getGraphqlCallbackError(error) ?? error.originalError ?? error,
  };
};

const logErrorDetails = ({ name, message, stack }: Error) => ({ name, message, stack });

const reportInternalError = (
  logger: LoggerService,
  { error, cause }: Extract<ClassifiedFieldError, { kind: 'internal' }>,
): void => {
  const path = error.path;
  try {
    const reason: unknown = cause.cause;
    logger.error('GraphQL field execution failed', {
      path,
      error: {
        ...logErrorDetails(cause),
        cause: reason instanceof Error ? logErrorDetails(reason) : reason,
      },
    });
  } catch (loggingError) {
    try {
      globalThis.console.error('GraphQL error logging failed', loggingError, {
        path,
        error: cause,
      });
    } catch {
      // Losing both diagnostic outputs must not discard partial data.
    }
  }
};

/** @throws {Error} the first internal error when internalErrors is 'rethrow'. */
const presentFieldErrors = (
  errors: readonly GraphQLError[],
  internalErrors: GraphqlInternalErrorMode,
  logger: LoggerService,
  captured: CapturedContext,
): readonly GraphQLError[] => {
  const classified = errors.map(
    (error): ClassifiedFieldError =>
      error.path ? classifyFieldError(error) : { kind: 'public', error },
  );
  if (internalErrors === 'rethrow') {
    const internal = classified.find((entry) => entry.kind === 'internal');
    if (internal) throw internal.cause;
  }
  const publicErrors = classified.map((entry) =>
    entry.kind === 'public'
      ? entry.error
      : toPublicError(entry.error, 'internal server error', { code: 'INTERNAL_ERROR' }),
  );
  captured.run(() => {
    for (const entry of classified) {
      if (entry.kind === 'internal') reportInternalError(logger, entry);
    }
  });
  return publicErrors;
};

const persistedParser =
  (documents: Readonly<Record<string, string>>): ParseRequestParams<RequestAccessor> =>
  async (req) => {
    // Let graphql-http validate the ID as its required string parameter before resolving it.
    const parseId = () => {
      if (req.method === 'GET') {
        const url = new URL(req.url);
        const params = url.searchParams;
        const ids = params.getAll('documentId');
        const id = !params.has('query') && ids.length === 1 ? ids[0] : undefined;
        params.set('query', id ?? '');
        return parseRequestParams({ ...req, url: url.href });
      }
      return parseRequestParams({
        ...req,
        body: async () => {
          const data: unknown = JSON.parse(await req.raw.bodyRaw());
          if (!isMatching({ documentId: P.string }, data) || isMatching({ query: P._ }, data)) {
            return { query: '' };
          }
          return { ...data, query: data.documentId };
        },
      });
    };
    const params = await parseId();
    if (!isMatching({ query: P.string }, params)) return params;
    const query = Object.getOwnPropertyDescriptor(documents, params.query)
      ? documents[params.query]
      : undefined;
    if (!params.query || typeof query !== 'string') {
      return [
        JSON.stringify({ errors: [{ message: 'Expected a registered documentId without query' }] }),
        { status: 400, statusText: 'Bad Request', headers: { 'content-type': 'application/json' } },
      ];
    }
    return { ...params, query };
  };

/**
 * @throws {Error} from handler.lib.ts:anonymous_L11
 * @throws {TypeError} from response.lib.ts:assertStatus
 */
export const handleGraphqlHttpRequest = async (options: {
  readonly persistedQueries: Readonly<Record<string, string>> | undefined;
  readonly request: RequestAccessor;
  readonly captured: CapturedContext;
  readonly execution: GraphqlExecution;
  readonly logger: LoggerService;
  readonly internalErrors: GraphqlInternalErrorMode;
}) => {
  const { request, captured, execution, logger, internalErrors } = options;
  let requestError = false;
  const handler = createHandler({
    ...(options.persistedQueries !== undefined && {
      parseRequestParams: persistedParser(options.persistedQueries),
    }),
    schema: execution.schema,
    execute: async (args) => {
      const result = await execution.execute(args, captured);
      const executionErrors = result.errors;
      requestError = result.data === undefined && Boolean(executionErrors?.length);
      if (!executionErrors?.length || requestError) return result;
      const errors = presentFieldErrors(executionErrors, internalErrors, logger, captured);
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
