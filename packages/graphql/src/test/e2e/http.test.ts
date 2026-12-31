import type { ErrorHandlerClass, Next, ZeltPrebuilt } from '@zeltjs/core';
import { createApp, ErrorHandler, http, Middleware, middlewareValue, request } from '@zeltjs/core';
import { GraphQLError, parse } from 'graphql';
import * as v from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import {
  args,
  computeGraphqlPrebuiltHash,
  gqlScalar,
  graphql,
  graphqlError,
  Mutation,
  Query,
  Resolver,
  readGraphqlArgs,
} from '../../index';

type UserPublic = {
  readonly id: string;
  readonly name: string;
};

const databaseFailure = new Error('private database failure');
const unionFailure = new GraphQLError('private union message', { nodes: parse('{user}') });
const graphFailure = new GraphQLError('private resolver message', {
  path: ['fabricated'],
  extensions: { code: 'SERVICE_CONNECT_ERROR', privateValue: 'private extension' },
});

const userResolver = (created: UserPublic[]) => {
  @Resolver()
  class UserResolver {
    @Query()
    user(): UserPublic {
      return { id: '1', name: 'Ada' };
    }

    invalidString() {
      return {
        id: {
          valueOf() {
            throw unionFailure;
          },
        },
      };
    }

    hit() {
      return {
        get __typename(): string {
          throw unionFailure;
        },
      };
    }

    async databaseUser(): Promise<UserPublic> {
      throw databaseFailure;
    }

    async users(): Promise<readonly Promise<UserPublic>[]> {
      return [Promise.resolve(this.user()), Promise.reject(graphFailure)];
    }

    *iterableUsers(): Iterable<Promise<UserPublic>> {
      yield Promise.resolve(this.user());
      yield Promise.reject(graphFailure);
    }

    asyncIterableUsers(): AsyncIterable<Promise<UserPublic>> {
      return {
        [Symbol.asyncIterator]: () => {
          const iterator = this.iterableUsers()[Symbol.iterator]();
          return { next: async () => iterator.next() };
        },
      };
    }

    async *generatedUsers(): AsyncIterable<UserPublic> {
      yield this.user();
      yield Promise.reject(graphFailure);
    }

    async *unavailableUsers(): AsyncIterable<UserPublic> {
      yield Promise.reject(graphFailure);
    }

    nullableUsers(): readonly (Promise<UserPublic> | null)[] {
      return [Promise.resolve(this.user()), null];
    }

    emptyUsers(): readonly UserPublic[] {
      return [];
    }

    emptyIterableUsers(): Iterable<UserPublic> {
      return {
        [Symbol.iterator]: () => {
          let first = true;
          let reads = 0;
          const end = {
            get done(): boolean {
              return ++reads === 1;
            },
            value: this.user(),
          };
          return {
            next: () => {
              if (!first) return { done: true, value: undefined };
              first = false;
              return end;
            },
          };
        },
      };
    }

    thenableIteratorEnd(): Iterable<UserPublic> {
      return {
        [Symbol.iterator]: () => {
          const end: IteratorReturnResult<undefined> = { done: true, value: undefined };
          let first = true;
          return {
            next: () => {
              if (!first) return end;
              first = false;
              return {
                ...end,
                // biome-ignore lint/suspicious/noThenProperty: Sync steps must not be awaited.
                then: (resolve: (step: typeof end) => void) => resolve(end),
              };
            },
          };
        },
      };
    }

    jsonValues(): readonly boolean[] {
      return [true];
    }

    failingJsonValues(): readonly boolean[] {
      return [false];
    }

    unavailable(): Promise<never> {
      return Promise.reject('private upstream failure');
    }

    returnedErrors(): readonly (UserPublic | Error)[] {
      return [this.user(), graphFailure];
    }

    returnedError(): Error {
      return graphFailure;
    }

    rows(): readonly Iterable<string>[] {
      const unreadable = {
        get [Symbol.iterator](): never {
          throw databaseFailure;
        },
      } as unknown as Iterable<string>;
      return [['ok'], unreadable, ['tail']];
    }

    invalidUser(): UserPublic {
      return { id: '1', name: null as unknown as string };
    }

    graphError(): UserPublic {
      throw graphFailure;
    }

    async publicError(): Promise<UserPublic> {
      throw graphqlError({
        code: 'SERVICE_CONNECT_ERROR',
        message: 'Service is temporarily unavailable.',
      });
    }

    checkedUser(
      input = args(
        v.object({
          quantity: v.pipe(v.number(), v.minValue(1, 'Must be positive')),
          token: v.string(),
        }),
      ),
    ): UserPublic {
      return { id: String(input.quantity), name: 'Ada' };
    }

    @Mutation()
    createUser(): UserPublic {
      const user = { id: '2', name: 'Grace' };
      created.push(user);
      return user;
    }
  }

  return UserResolver;
};
describe('prebuilt HTTP endpoints', () => {
  const UserResolver = userResolver([]);
  it('executes requests using the prebuilt runtime when the key matches', async () => {
    const resolversHash = await computeGraphqlPrebuiltHash('/graphql', [UserResolver]);
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          graphql: {
            runtime: {
              schemaSdl: `type Query {\n  user: UserPublic\n}\n\ntype UserPublic {\n  id: String!\n  name: String!\n}\n`,
              bindings: { Query: { user: { resolver: 'UserResolver', method: 'user' } } },
            },
            resolversHash,
          },
        },
      },
    };

    const endpoint = graphql({ path: '/graphql', resolvers: [UserResolver] });
    const app = createApp([
      http({ children: [endpoint, http({ path: '/v2', children: [endpoint] })] }),
      http({ name: 'other', children: [endpoint] }),
    ]);
    const running = await app.createRuntime({ prebuilt });
    try {
      const init = {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ user { id name } }' }),
      };
      const results = await Promise.all([
        running.http.request('/graphql', init),
        running.http.request('/v2/graphql', init),
        running.other.request('/graphql', init),
      ]);
      for (const result of results)
        await expect(result.json()).resolves.toEqual({ data: { user: { id: '1', name: 'Ada' } } });
    } finally {
      await running.shutdown();
    }
  });

  it('looks up the prebuilt entry under the explicit `name` when one is given', async () => {
    const resolversHash = await computeGraphqlPrebuiltHash('/graphql', [UserResolver]);
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          storefront: {
            runtime: {
              schemaSdl: `type Query {\n  user: UserPublic\n}\n\ntype UserPublic {\n  id: String!\n}\n`,
              bindings: { Query: { user: { resolver: 'UserResolver', method: 'user' } } },
            },
            resolversHash,
          },
        },
      },
    };

    const app = createApp([
      http({
        controllers: [],
        children: [graphql({ path: '/graphql', resolvers: [UserResolver], name: 'storefront' })],
      }),
    ]);
    const running = await app.createRuntime({ prebuilt });
    const response = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ user { id } }' }),
    });

    await expect(response.json()).resolves.toEqual({ data: { user: { id: '1' } } });
  });
});

describe.each(['sync', 'async'] as const)('GraphQL HTTP context mode: %s', (contextMode) => {
  it('preserves HTTP middleware values and resolver args across asynchronous execution', async () => {
    @Middleware
    class Identity {
      async use(next: Next<string>, req = request()) {
        await Promise.resolve();
        return next(req.header('X-Request-Id') ?? '');
      }
    }
    @Resolver()
    class PortableResolver {
      @Query()
      async value(input = readGraphqlArgs<{ id: string }>(), identity = middlewareValue(Identity)) {
        await Promise.resolve();
        return `${input.id}:${identity}`;
      }
    }
    const resolversHash = await computeGraphqlPrebuiltHash('/graphql', [PortableResolver]);
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          graphql: {
            runtime: {
              schemaSdl: 'type Query { value(id: ID!): String! }',
              bindings: { Query: { value: { resolver: 'PortableResolver', method: 'value' } } },
            },
            resolversHash,
          },
        },
      },
    };
    const app = createApp(
      [
        http({
          middlewares: [Identity],
          children: [graphql({ path: '/graphql', resolvers: [PortableResolver] })],
        }),
      ],
      { contextMode },
    );
    const running = await app.createRuntime({ prebuilt });
    try {
      const responses = await Promise.all(
        Array.from({ length: 20 }, (_, id) =>
          running.http.request('/graphql', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Request-Id': String(id) },
            body: JSON.stringify({
              query: 'query($id: ID!) { value(id: $id) }',
              variables: { id: String(id) },
            }),
          }),
        ),
      );
      for (const [id, response] of responses.entries()) {
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ data: { value: `${id}:${id}` } });
      }
    } finally {
      await running.shutdown();
    }
  });
});

describe('GraphQL HTTP protocol', () => {
  const withEndpoint = async (
    run: (
      request: (path: string, init?: RequestInit) => Promise<Response>,
      created: readonly UserPublic[],
    ) => Promise<void>,
    options: Pick<
      Parameters<typeof graphql>[0],
      'allowMultipleMutations' | 'internalErrors' | 'persistedQueries'
    > = {},
    errorHandlers: readonly ErrorHandlerClass[] = [],
  ) => {
    const created: UserPublic[] = [];
    const UserResolver = userResolver(created);
    const resolversHash = await computeGraphqlPrebuiltHash('/graphql', [UserResolver]);
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          graphql: {
            runtime: {
              schemaSdl: `
                scalar JSON
                union Hit = UserPublic
                type Query {
                  invalidString: UserPublic
                  hit: Hit
                  user: UserPublic
                  byInt(value: Int!): UserPublic
                  defaulted(value: Int! = 1): UserPublic
                  broken: UserPublic!
                  databaseUser: UserPublic
                  graphError: UserPublic
                  publicError: UserPublic
                  users: [UserPublic]
                  requiredItems: [UserPublic!]
                  iterableUsers: [UserPublic]
                  asyncIterableUsers: [UserPublic]
                  generatedUsers: [UserPublic]
                  unavailableUsers: [UserPublic]
                  nullableUsers: [UserPublic]
                  emptyUsers: [UserPublic]
                  emptyIterableUsers: [UserPublic]
                  thenableIteratorEnd: [UserPublic]
                  jsonValues: [JSON]
                  failingJsonValues: [JSON]
                  unavailable: String
                  returnedErrors: [UserPublic]
                  returnedError: UserPublic
                  invalidUser: UserPublic
                  rows: [[String]]
                  notIterable(value: Int): [UserPublic]
                  checkedUser(quantity: Int!, token: String!): UserPublic
                }
                type Mutation { createUser: UserPublic }
                type UserPublic { id: ID! name: String! }
              `,
              typeChecks: { UserPublic: 'typename' },
              bindings: {
                Query: {
                  invalidString: { resolver: 'UserResolver', method: 'invalidString' },
                  hit: { resolver: 'UserResolver', method: 'hit' },
                  user: { resolver: 'UserResolver', method: 'user' },
                  byInt: { resolver: 'UserResolver', method: 'user' },
                  defaulted: { resolver: 'UserResolver', method: 'user' },
                  broken: { resolver: 'UserResolver', method: 'missing' },
                  databaseUser: { resolver: 'UserResolver', method: 'databaseUser' },
                  graphError: { resolver: 'UserResolver', method: 'graphError' },
                  publicError: { resolver: 'UserResolver', method: 'publicError' },
                  users: { resolver: 'UserResolver', method: 'users' },
                  requiredItems: { resolver: 'UserResolver', method: 'users' },
                  iterableUsers: { resolver: 'UserResolver', method: 'iterableUsers' },
                  asyncIterableUsers: { resolver: 'UserResolver', method: 'asyncIterableUsers' },
                  generatedUsers: { resolver: 'UserResolver', method: 'generatedUsers' },
                  unavailableUsers: { resolver: 'UserResolver', method: 'unavailableUsers' },
                  nullableUsers: { resolver: 'UserResolver', method: 'nullableUsers' },
                  emptyUsers: { resolver: 'UserResolver', method: 'emptyUsers' },
                  emptyIterableUsers: { resolver: 'UserResolver', method: 'emptyIterableUsers' },
                  thenableIteratorEnd: { resolver: 'UserResolver', method: 'thenableIteratorEnd' },
                  jsonValues: { resolver: 'UserResolver', method: 'jsonValues' },
                  failingJsonValues: { resolver: 'UserResolver', method: 'failingJsonValues' },
                  unavailable: { resolver: 'UserResolver', method: 'unavailable' },
                  returnedErrors: { resolver: 'UserResolver', method: 'returnedErrors' },
                  returnedError: { resolver: 'UserResolver', method: 'returnedError' },
                  invalidUser: { resolver: 'UserResolver', method: 'invalidUser' },
                  rows: { resolver: 'UserResolver', method: 'rows' },
                  notIterable: { resolver: 'UserResolver', method: 'user' },
                  checkedUser: { resolver: 'UserResolver', method: 'checkedUser' },
                },
                Mutation: { createUser: { resolver: 'UserResolver', method: 'createUser' } },
              },
              scalars: {
                JSON: gqlScalar('JSON', {
                  serialize: (value: boolean) =>
                    value
                      ? {
                          label: 'ok',
                          // biome-ignore lint/suspicious/noThenProperty: A scalar can serialize a thenable object as data.
                          then: (resolve: (value: string) => void) => resolve('other'),
                        }
                      : Promise.reject(graphFailure),
                }),
              },
            },
            resolversHash,
          },
        },
      },
    };
    const running = await createApp([
      http({
        children: [graphql({ path: '/graphql', resolvers: [UserResolver], ...options })],
        errorHandlers,
      }),
    ]).createRuntime({ prebuilt });
    try {
      await run((path, init) => running.http.request(path, init), created);
    } finally {
      await running.shutdown();
    }
  };

  const postJson = (payload: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  it('resolves persisted documents before operation selection and variable coercion', async () => {
    const persistedQueries = {
      viewer:
        'query A { user { id } } query B($show: Boolean!) { user { name @include(if: $show) } }',
      create: 'mutation { createUser { id } }',
    };
    await withEndpoint(
      async (request, created) => {
        const result = await request('/graphql?documentId=viewer&operationName=A');
        expect(await result.json()).toEqual({ data: { user: { id: '1' } } });
        const viewer = await request(
          '/graphql',
          postJson({ documentId: 'viewer', operationName: 'B', variables: { show: true } }),
        );
        expect(await viewer.json()).toEqual({ data: { user: { name: 'Ada' } } });
        expect((await request('/graphql?documentId=create')).status).toBe(405);
        expect(created).toHaveLength(0);
        const resultPost = await request('/graphql', postJson({ documentId: 'create' }));
        expect(await resultPost.json()).toEqual({ data: { createUser: { id: '2' } } });
        expect(created).toHaveLength(1);
      },
      { persistedQueries },
    );
  });

  it('rejects arbitrary and ambiguous requests without executing mutations', async () => {
    const query = 'mutation { createUser { id } }';
    await withEndpoint(
      async (request, created) => {
        for (const payload of [
          { query },
          { query, documentId: 'create' },
          {},
          { documentId: 1 },
          { documentId: 'missing' },
          { documentId: 'constructor' },
          { documentId: query },
          [{ documentId: 'create' }],
        ]) {
          const result = await request('/graphql', postJson(payload));
          expect(result.status).toBe(400);
          expect(await result.json()).toMatchObject({
            errors: [{ message: expect.stringContaining('documentId') }],
          });
        }
        for (const search of ['query=x', 'documentId=create&query=', 'documentId=a&documentId=b']) {
          expect((await request(`/graphql?${search}`)).status).toBe(400);
        }
        expect(created).toHaveLength(0);
      },
      { persistedQueries: { create: query } },
    );
  });

  it('masks resolver exceptions and logs the original while retaining partial data', async () => {
    using log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await withEndpoint(async (request) => {
      const query = '{ user { id } databaseUser { id } actual: graphError { id } }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).not.toContain('private');
      expect(body).not.toContain('fabricated');
      expect(JSON.parse(body)).toMatchObject({
        data: { user: { id: '1' }, databaseUser: null, actual: null },
        errors: expect.arrayContaining(
          ['databaseUser', 'actual'].map((field) => ({
            message: 'internal server error',
            path: [field],
            locations: [expect.objectContaining({ line: 1 })],
            extensions: { code: 'INTERNAL_ERROR' },
          })),
        ),
      });
      expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toContainEqual(
        expect.objectContaining({
          path: ['databaseUser'],
          error: expect.objectContaining({ message: databaseFailure.message }),
        }),
      );
    });
  });

  it.each([
    { failure: 'a transport failure', fallbackThrows: false },
    { failure: 'failures in both log outputs', fallbackThrows: true },
  ])('returns masked partial data after $failure', async ({ fallbackThrows }) => {
    const transportError = new Error('log destination unavailable');
    using _transport = vi.spyOn(console, 'log').mockImplementation(() => {
      throw transportError;
    });
    using fallback = vi.spyOn(console, 'error').mockImplementation(() => {
      if (fallbackThrows) throw new Error('console output unavailable');
    });
    await withEndpoint(async (request) => {
      const query = '{ user { id } databaseUser { id } }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { user: { id: '1' }, databaseUser: null },
        errors: [{ path: ['databaseUser'], extensions: { code: 'INTERNAL_ERROR' } }],
      });

      expect(fallback).toHaveBeenCalledWith('GraphQL error logging failed', transportError, {
        path: ['databaseUser'],
        error: expect.objectContaining({ message: databaseFailure.message }),
      });
    });
  });

  it('logs a non-Error rejection reason on the server', async () => {
    using transport = vi.spyOn(console, 'log').mockImplementation(() => {});
    await withEndpoint(async (request) => {
      const response = await request(`/graphql?query=${encodeURIComponent('{ unavailable }')}`);
      const body = await response.text();
      expect(body).not.toContain('private upstream failure');
      expect(JSON.parse(body)).toMatchObject({
        errors: [{ extensions: { code: 'INTERNAL_ERROR' } }],
      });
      const entry = transport.mock.calls.find(([line]) =>
        String(line).includes('GraphQL field execution failed'),
      );
      expect(entry && JSON.parse(String(entry[0]))).toMatchObject({
        path: ['unavailable'],
        error: { raw: expect.stringContaining('private upstream failure') },
      });
    });
  });

  it.each([
    { field: 'invalidString', failure: unionFailure },
    { field: 'hit', failure: unionFailure },
    { field: 'databaseUser', failure: databaseFailure },
    { field: 'graphError', failure: graphFailure },
    { field: 'users', failure: graphFailure },
    { field: 'iterableUsers', failure: graphFailure },
    { field: 'asyncIterableUsers', failure: graphFailure },
    { field: 'generatedUsers', failure: graphFailure },
    { field: 'unavailableUsers', failure: graphFailure },
    { field: 'returnedErrors', failure: graphFailure },
    { field: 'returnedError', failure: graphFailure },
  ])(
    'passes the original exception from $field to the HTTP error handler',
    async ({ field, failure }) => {
      const seen: Error[] = [];
      @ErrorHandler
      class ResolverErrorHandler {
        onError(error: Error) {
          seen.push(error);
          return Response.json({ code: 'UNAVAILABLE' }, { status: 503 });
        }
      }

      await withEndpoint(
        async (request) => {
          const query = `{ user { id } publicError { id } ${field} { ... on UserPublic { id } } }`;
          const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
          expect(response.status).toBe(503);
          expect(await response.json()).toEqual({ code: 'UNAVAILABLE' });
          expect(seen).toHaveLength(1);
          expect(seen[0]).toBe(failure);
        },
        { internalErrors: 'rethrow' },
        [ResolverErrorHandler],
      );
    },
  );

  it.each([
    { field: 'users', result: [{ id: '1' }, null], path: ['result', 1] },
    { field: 'iterableUsers', result: [{ id: '1' }, null], path: ['result', 1] },
    { field: 'asyncIterableUsers', result: [{ id: '1' }, null], path: ['result', 1] },
    { field: 'returnedErrors', result: [{ id: '1' }, null], path: ['result', 1] },
    { field: 'requiredItems', result: null, path: ['result', 1] },
    { field: 'generatedUsers', result: null, path: ['result'] },
    { field: 'unavailableUsers', result: null, path: ['result'] },
    { field: 'invalidString', result: null, path: ['result', 'id'] },
    { field: 'hit', result: null, path: ['result'] },
    { field: 'returnedError', result: null, path: ['result'] },
  ])(
    'masks failures in $field while preserving GraphQL null propagation',
    async ({ field, result, path }) => {
      await withEndpoint(async (request) => {
        const query = `{ user { id } result: ${field} { ... on UserPublic { id } } }`;
        const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({
          data: { user: { id: '1' }, result },
          errors: [
            {
              path,
              message: 'internal server error',
              extensions: { code: 'INTERNAL_ERROR' },
            },
          ],
        });
      });
    },
  );

  it('preserves explicitly returned null items and empty lists', async () => {
    await withEndpoint(async (request) => {
      const query = '{ nullableUsers { id } emptyUsers { id } }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { nullableUsers: [{ id: '1' }, null], emptyUsers: [] },
      });
    });
  });

  it.each(['emptyIterableUsers', 'thenableIteratorEnd'])(
    'preserves synchronous iterator termination for %s',
    async (field) => {
      await withEndpoint(async (request) => {
        const query = `{ ${field} { id } }`;
        const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
        expect(await response.json()).toEqual({ data: { [field]: [] } });
      });
    },
  );

  it('preserves synchronous scalar output and handles native Promise rejection', async () => {
    await withEndpoint(async (request) => {
      const query = '{ jsonValues failingJsonValues }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(await response.json()).toMatchObject({
        data: { jsonValues: [{ label: 'ok' }], failingJsonValues: [null] },
        errors: [{ path: ['failingJsonValues', 0], extensions: { code: 'INTERNAL_ERROR' } }],
      });
    });
  });

  it.each(['mask', 'rethrow'] as const)(
    'returns public field errors with internalErrors %s',
    async (internalErrors) => {
      await withEndpoint(
        async (request) => {
          const query = '{ user { id } service: publicError { id } }';
          const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
          expect(response.status).toBe(200);
          expect(await response.json()).toEqual({
            data: { user: { id: '1' }, service: null },
            errors: [
              {
                message: 'Service is temporarily unavailable.',
                locations: [{ line: 1, column: 15 }],
                path: ['service'],
                extensions: { code: 'SERVICE_CONNECT_ERROR' },
              },
            ],
          });
        },
        { internalErrors },
      );
    },
  );

  it.each(['mask', 'rethrow'] as const)(
    'returns safe Zelt argument issues with internalErrors %s',
    async (internalErrors) => {
      await withEndpoint(
        async (request) => {
          const query = '{ checkedUser(quantity: 0, token: "private sibling input") { id } }';
          const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
          expect(response.status).toBe(200);
          const body = await response.text();
          expect(body).not.toContain('private sibling input');
          expect(JSON.parse(body)).toMatchObject({
            data: { checkedUser: null },
            errors: [
              {
                path: ['checkedUser'],
                extensions: {
                  code: 'GRAPHQL_ARGS_VALIDATION_FAILED',
                  issues: [{ message: 'Must be positive', path: ['quantity'] }],
                },
              },
            ],
          });
        },
        { internalErrors },
      );
    },
  );

  it('passes a result that violates the schema to the HTTP error handler', async () => {
    const seen: Error[] = [];
    @ErrorHandler
    class ResolverErrorHandler {
      onError(error: Error) {
        seen.push(error);
        return Response.json({ code: 'UNAVAILABLE' }, { status: 503 });
      }
    }

    await withEndpoint(
      async (request) => {
        const query = '{ user { id } invalidUser { id name } }';
        const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
        expect(response.status).toBe(503);
        expect(seen).toHaveLength(1);
        expect(seen[0]?.message).toContain('Cannot return null for non-nullable field');
      },
      { internalErrors: 'rethrow' },
      [ResolverErrorHandler],
    );
  });

  it('masks a result that violates the schema on a field with arguments', async () => {
    await withEndpoint(async (request) => {
      const query = '{ user { id } notIterable(value: 1) { id } }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { user: { id: '1' }, notIterable: null },
        errors: [{ path: ['notIterable'], extensions: { code: 'INTERNAL_ERROR' } }],
      });
    });
  });

  it('fails only the list item whose nested list cannot be read', async () => {
    await withEndpoint(async (request) => {
      const response = await request(`/graphql?query=${encodeURIComponent('{ rows }')}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { rows: [['ok'], null, ['tail']] },
        errors: [{ path: ['rows', 1], extensions: { code: 'INTERNAL_ERROR' } }],
      });
    });
  });

  it('masks a result that violates the schema', async () => {
    await withEndpoint(async (request) => {
      const query = '{ user { id } invalidUser { id name } }';
      const response = await request(`/graphql?query=${encodeURIComponent(query)}`);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        data: { user: { id: '1' }, invalidUser: null },
        errors: [{ path: ['invalidUser', 'name'], extensions: { code: 'INTERNAL_ERROR' } }],
      });
    });
  });

  it.each(['mask', 'rethrow'] as const)(
    'keeps an engine field argument error public with internalErrors %s',
    async (internalErrors) => {
      await withEndpoint(
        async (request) => {
          const response = await request('/graphql', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/graphql-response+json',
            },
            body: JSON.stringify({
              query: 'query ($value: Int) { user { id } defaulted(value: $value) { id } }',
              variables: { value: null },
            }),
          });
          expect(response.status).toBe(200);
          const body = await response.json();
          expect(body).toMatchObject({
            data: { user: { id: '1' }, defaulted: null },
            errors: [{ path: ['defaulted'], message: expect.stringContaining('Argument') }],
          });
          expect(JSON.stringify(body)).not.toContain('INTERNAL_ERROR');
        },
        { internalErrors },
      );
    },
  );

  it.each([
    { internalErrors: 'mask', field: 'byInt(value: 1)', path: ['byInt'] },
    { internalErrors: 'rethrow', field: 'byInt(value: 1)', path: ['byInt'] },
    { internalErrors: 'mask', field: 'nullableUsers', path: ['nullableUsers', 0] },
    { internalErrors: 'rethrow', field: 'nullableUsers', path: ['nullableUsers', 0] },
  ] as const)(
    'keeps a directive argument error under $field public with internalErrors $internalErrors',
    async ({ internalErrors, field, path }) => {
      await withEndpoint(
        async (request) => {
          const response = await request('/graphql', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/graphql-response+json',
            },
            body: JSON.stringify({
              query: `query ($b: Boolean = true) { ${field} { id @include(if: $b) } }`,
              variables: { b: null },
            }),
          });
          expect(response.status).toBe(200);
          const body = await response.json();
          expect(body).toMatchObject({
            errors: [{ path, message: expect.stringContaining('Argument') }],
          });
          expect(JSON.stringify(body)).not.toContain('INTERNAL_ERROR');
        },
        { internalErrors },
      );
    },
  );

  it('serves GET queries with GraphQL response media type negotiation', async () => {
    await withEndpoint(async (request) => {
      const response = await request(
        `/graphql?query=${encodeURIComponent('{ user { id name } }')}`,
        {
          headers: { accept: 'application/graphql-response+json' },
        },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('application/graphql-response+json');
      expect(await response.json()).toEqual({ data: { user: { id: '1', name: 'Ada' } } });
    });
  });

  it.each([
    { accept: 'application/graphql-response+json', status: 400 },
    { accept: 'application/json', status: 200 },
  ])(
    'classifies variable errors for $accept while preserving execution errors',
    async ({ accept, status }) => {
      await withEndpoint(async (request) => {
        const send = (query: string, variables: unknown) =>
          request('/graphql', {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept },
            body: JSON.stringify({ query, variables }),
          });
        for (const variables of [{}, { value: 'wrong' }, { value: null }]) {
          const response = await send(
            'query($value: Int!) { byInt(value: $value) { id } }',
            variables,
          );
          expect(response.status).toBe(status);
          const result = await response.json();
          expect(result).toHaveProperty('errors');
          expect(result).not.toHaveProperty('data');
        }
        const valid = await send('query($value: Int!) { byInt(value: $value) { id } }', {
          value: 1,
        });
        expect(valid.status).toBe(200);
        expect(await valid.json()).toEqual({ data: { byInt: { id: '1' } } });
        const failure = await send('{ broken { id } }', {});
        expect(failure.status).toBe(200);
        expect(await failure.json()).toMatchObject({ data: null, errors: [{ path: ['broken'] }] });
      });
    },
  );

  it.each(['Application/JSON', 'APPLICATION/JSON; charset=utf-8'])(
    'accepts the JSON media type %s',
    async (contentType) => {
      await withEndpoint(async (request) => {
        const response = await request('/graphql', {
          method: 'POST',
          headers: { 'content-type': contentType },
          body: JSON.stringify({ query: '{ user { id } }' }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ data: { user: { id: '1' } } });
      });
    },
  );

  it('rejects mutations sent over GET', async () => {
    await withEndpoint(async (request) => {
      const response = await request(
        `/graphql?query=${encodeURIComponent('mutation { createUser { id } }')}`,
      );
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    });
  });

  it.each([
    {
      accept: 'application/graphql-response+json',
      status: 400,
      query: `mutation {
        first: createUser { id }
        ...OtherMutation
      }
      fragment OtherMutation on Mutation { ... on Mutation { second: createUser { id } } }`,
    },
    {
      accept: 'application/json',
      status: 200,
      query: 'mutation { first: createUser { id } second: createUser @skip(if: true) { id } }',
    },
  ])(
    'rejects multiple mutation fields before any write for $accept',
    async ({ accept, status, query }) => {
      await withEndpoint(async (request, created) => {
        const response = await request('/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept },
          body: JSON.stringify({ query }),
        });
        expect(response.status).toBe(status);
        const result: unknown = await response.json();
        expect(result).not.toHaveProperty('data');
        expect(result).toMatchObject({
          errors: [{ extensions: { code: 'GRAPHQL_MUTATION_LIMIT_EXCEEDED' } }],
        });
        expect(created).toEqual([]);
      });
    },
  );

  it('limits the selected operation and counts merged response names once', async () => {
    await withEndpoint(async (request, created) => {
      const response = await request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          query: `
            mutation Selected { __typename createUser { id } ...SameResponse }
            mutation Unselected { first: createUser { id } second: createUser { id } }
            fragment SameResponse on Mutation { createUser { name } }
          `,
          operationName: 'Selected',
        }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        data: { __typename: 'Mutation', createUser: { id: '2', name: 'Grace' } },
      });
      expect(created).toEqual([{ id: '2', name: 'Grace' }]);
    });
  });

  it('allows multiple mutation fields when the endpoint opts in', async () => {
    await withEndpoint(
      async (request) => {
        const response = await request('/graphql', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            query: 'mutation { first: createUser { id } second: createUser { name } }',
          }),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
          data: { first: { id: '2' }, second: { name: 'Grace' } },
        });
      },
      { allowMultipleMutations: true },
    );
  });

  it.each([
    { headers: { 'content-type': 'application/json' }, body: '{', status: 400 },
    { headers: { 'content-type': 'text/plain' }, body: '{ user { id } }', status: 415 },
    {
      headers: { 'content-type': 'application/json', accept: 'text/html' },
      body: JSON.stringify({ query: '{ user { id } }' }),
      status: 406,
    },
  ])('returns $status for an invalid HTTP request', async ({ headers, body, status }) => {
    await withEndpoint(async (request) => {
      const response = await request('/graphql', { method: 'POST', headers, body });
      expect(response.status).toBe(status);
    });
  });

  it.each(['mask', 'rethrow'] as const)(
    'preserves GraphQL request validation with internalErrors %s',
    async (internalErrors) => {
      await withEndpoint(
        async (request) => {
          const response = await request('/graphql', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'application/graphql-response+json',
            },
            body: JSON.stringify({ query: '{ missing }' }),
          });
          expect(response.status).toBe(400);
          expect(await response.json()).toMatchObject({
            errors: [{ message: expect.stringContaining('Cannot query field') }],
          });
        },
        { internalErrors },
      );
    },
  );
});
