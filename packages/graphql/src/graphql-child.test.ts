import type { Next, ServiceResolver, ZeltPrebuilt } from '@zeltjs/core';
import { createApp, http, Middleware, middlewareValue, request } from '@zeltjs/core';
import { getClassMetadata } from '@zeltjs/decorator-metadata';
import { describe, expect, it } from 'vitest';
import { readGraphqlArgs } from './args.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import { getGraphqlControllerMetadata, getResolverMetadata } from './graphql-metadata.lib';
import type { GqlOutput } from './index';
import { gqlScalar, graphql, Mutation, Query, ResolveField, Resolver } from './index';
import { computeGraphqlPrebuiltHash } from './prebuilt-hash.lib';

type UserPublic = {
  readonly id: string;
  readonly name: string;
};

@Resolver()
class UserResolver {
  @Query()
  user(): UserPublic {
    return { id: '1', name: 'Ada' };
  }

  @Mutation()
  createUser(): UserPublic {
    return { id: '2', name: 'Grace' };
  }

  @ResolveField()
  posts(_parent: UserPublic): readonly string[] {
    return [];
  }
}

const CentsScalar = gqlScalar('Cents', { serialize: (value: number) => `${value}c` });

@Resolver()
class PriceResolver {
  @Query()
  price(): GqlOutput<typeof CentsScalar> {
    return 500;
  }
}

const pricePrebuilt = (resolversHash: string): ZeltPrebuilt => ({
  version: 1,
  features: {
    graphql: {
      graphql: {
        runtime: {
          schemaSdl: 'type Query {\n  price: Cents!\n}\n\nscalar Cents\n',
          bindings: { Query: { price: { resolver: 'PriceResolver', method: 'price' } } },
          scalarNames: ['Cents'],
        },
        resolversHash,
      },
    },
  },
});

const createServiceResolver = (
  prebuilt: ZeltPrebuilt | undefined,
  instances: ReadonlyMap<object, object> = new Map(),
): ServiceResolver => ({
  get: async <T extends object>(cls: new (...args: never[]) => T): Promise<T> => {
    const instance = instances.get(cls);
    return (instance ?? new cls()) as T;
  },
  registerShutdown: (callback) => async () => callback(),
  prebuilt,
});

describe('graphql HTTP child helper', () => {
  it('returns an HTTP-mountable feature module with a GraphQL controller', () => {
    const child = graphql({ path: '/graphql', resolvers: [UserResolver] });

    expect(child.path).toBe('/graphql');
    expect(child.blueprint().getControllers()).toHaveLength(1);

    const controller = child.blueprint().getControllers()[0];
    expect(controller).toBeDefined();
    if (!controller) throw new Error('missing controller');

    const controllerMetadata = getClassMetadata(controller);
    expect(controllerMetadata?.props).toContainEqual({
      decorator: 'Controller',
      basePath: '/',
    });

    expect(getGraphqlControllerMetadata(controller)).toEqual({
      key: 'graphql',
      path: '/graphql',
      resolvers: [UserResolver],
      scalars: [],
    });
  });

  it('uses the explicit `name` as the key instead of the default', () => {
    const child = graphql({ path: '/graphql', resolvers: [UserResolver], name: 'storefront' });
    const controller = child.blueprint().getControllers()[0];
    if (!controller) throw new Error('missing controller');

    expect(getGraphqlControllerMetadata(controller)).toEqual({
      key: 'storefront',
      path: '/graphql',
      resolvers: [UserResolver],
      scalars: [],
    });
  });

  it('carries a `schema` ref through to controller metadata when given', () => {
    const schema = { sdl: 'type Query { user: UserPublic }' };
    const child = graphql({ path: '/graphql', resolvers: [UserResolver], schema });
    const controller = child.blueprint().getControllers()[0];
    if (!controller) throw new Error('missing controller');

    expect(getGraphqlControllerMetadata(controller)).toEqual({
      key: 'graphql',
      path: '/graphql',
      resolvers: [UserResolver],
      scalars: [],
      schema,
    });
  });

  it('carries `scalars` through to controller metadata when given', () => {
    const child = graphql({ path: '/graphql', resolvers: [PriceResolver], scalars: [CentsScalar] });
    const controller = child.blueprint().getControllers()[0];
    if (!controller) throw new Error('missing controller');

    expect(getGraphqlControllerMetadata(controller)).toEqual({
      key: 'graphql',
      path: '/graphql',
      resolvers: [PriceResolver],
      scalars: [CentsScalar],
    });
  });

  it('rejects `scalars` on a schema-first endpoint', () => {
    expect(() =>
      graphql({
        path: '/graphql',
        resolvers: [PriceResolver],
        scalars: [CentsScalar],
        schema: { sdl: 'scalar Cents\n\ntype Query { price: Cents! }' },
      }),
    ).toThrow(
      'GraphQL endpoint "graphql" passes both `schema` and `scalars`. Schema-first endpoints do not support custom scalars yet.',
    );
  });

  it('accepts a `name` made only of letters, digits, underscores, and hyphens', () => {
    expect(() =>
      graphql({ path: '/graphql', resolvers: [UserResolver], name: 'api-v1_2' }),
    ).not.toThrow();
  });

  it('rejects a `name` containing a slash', () => {
    expect(() => graphql({ path: '/graphql', resolvers: [UserResolver], name: 'api/v1' })).toThrow(
      /Invalid GraphQL endpoint name "api\/v1"/,
    );
  });

  it('rejects a `name` containing a backslash', () => {
    expect(() => graphql({ path: '/graphql', resolvers: [UserResolver], name: 'api\\v1' })).toThrow(
      /Invalid GraphQL endpoint name/,
    );
  });

  it('rejects a `name` made only of dots', () => {
    expect(() => graphql({ path: '/graphql', resolvers: [UserResolver], name: '..' })).toThrow(
      /Invalid GraphQL endpoint name/,
    );
  });

  it('rejects an empty `name`', () => {
    expect(() => graphql({ path: '/graphql', resolvers: [UserResolver], name: '' })).toThrow(
      /Invalid GraphQL endpoint name/,
    );
  });

  it.each(['con', 'PRN', 'Aux', 'nul', 'com1', 'COM9', 'lpt1', 'LPT9'])(
    'rejects the reserved Windows device name %s regardless of case',
    (reserved) => {
      expect(() =>
        graphql({ path: '/graphql', resolvers: [UserResolver], name: reserved }),
      ).toThrow(/reserved Windows device name/);
    },
  );

  it('does not treat a reserved name as a substring match (e.g. `console`)', () => {
    expect(() =>
      graphql({ path: '/graphql', resolvers: [UserResolver], name: 'console' }),
    ).not.toThrow();
  });
});

describe('resolver name collision detection', () => {
  it('throws when two resolver classes share the same name', () => {
    const makeResolver = (name: string): GraphqlResolverClass => {
      @Resolver()
      class DynamicResolver {
        @Query()
        dummy(): string {
          return '';
        }
      }
      Object.defineProperty(DynamicResolver, 'name', { value: name });
      return DynamicResolver;
    };

    const resolverA = makeResolver('DuplicateName');
    const resolverB = makeResolver('DuplicateName');

    expect(() => graphql({ path: '/graphql', resolvers: [resolverA, resolverB] })).toThrow(
      /duplicate.*resolver.*DuplicateName/i,
    );
  });
});

describe('GraphQL resolver decorators', () => {
  it('records resolver and operation metadata', () => {
    expect(getResolverMetadata(UserResolver)).toEqual({ kind: 'resolver' });

    const meta = getClassMetadata(UserResolver);
    expect(meta?.methods).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'user',
          props: expect.arrayContaining([{ kind: 'query' }]),
        }),
        expect.objectContaining({
          name: 'createUser',
          props: expect.arrayContaining([{ kind: 'mutation' }]),
        }),
        expect.objectContaining({
          name: 'posts',
          props: expect.arrayContaining([{ kind: 'resolveField' }]),
        }),
      ]),
    );
  });
});

describe('graphql realize() prebuilt requirements', () => {
  it('throws when the runtime resolver has no prebuilt module', async () => {
    const child = graphql({ path: '/graphql', resolvers: [UserResolver] });

    await expect(child.realize(createServiceResolver(undefined))).rejects.toThrow(
      /requires a prebuilt module/i,
    );
  });

  it('throws when the prebuilt module has no entry for this key', async () => {
    const child = graphql({ path: '/graphql', resolvers: [UserResolver] });
    const prebuilt: ZeltPrebuilt = { version: 1, features: { graphql: {} } };

    await expect(child.realize(createServiceResolver(prebuilt))).rejects.toThrow(
      /no graphql prebuilt entry for key "graphql"/i,
    );
  });

  it('throws when the prebuilt entry hash no longer matches the resolvers', async () => {
    const child = graphql({ path: '/graphql', resolvers: [UserResolver] });
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          graphql: {
            runtime: {
              schemaSdl: `type Query {\n  user: UserPublic\n}\n\ntype UserPublic {\n  id: String!\n}\n`,
              bindings: { Query: { user: { resolver: 'UserResolver', method: 'user' } } },
            },
            resolversHash: 'stale-hash',
          },
        },
      },
    };

    await expect(child.realize(createServiceResolver(prebuilt))).rejects.toThrow(/stale/i);
  });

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

    const app = createApp([
      http({
        controllers: [],
        children: [graphql({ path: '/graphql', resolvers: [UserResolver] })],
      }),
    ]);
    const running = await app.createRuntime({ prebuilt });
    const response = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ user { id name } }' }),
    });

    await expect(response.json()).resolves.toEqual({
      data: { user: { id: '1', name: 'Ada' } },
    });
  });

  it('serializes scalar values through the scalars the endpoint registers', async () => {
    const prebuilt = pricePrebuilt(
      await computeGraphqlPrebuiltHash('/graphql', [PriceResolver], [CentsScalar]),
    );
    const app = createApp([
      http({
        controllers: [],
        children: [
          graphql({ path: '/graphql', resolvers: [PriceResolver], scalars: [CentsScalar] }),
        ],
      }),
    ]);
    const running = await app.createRuntime({ prebuilt });
    const response = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ price }' }),
    });

    await expect(response.json()).resolves.toEqual({ data: { price: '500c' } });
  });

  it('treats the prebuilt entry as stale once the registered scalars change', async () => {
    const prebuilt = pricePrebuilt(
      await computeGraphqlPrebuiltHash('/graphql', [PriceResolver], [CentsScalar]),
    );
    const child = graphql({ path: '/graphql', resolvers: [PriceResolver] });

    await expect(child.realize(createServiceResolver(prebuilt))).rejects.toThrow(/stale/i);
  });

  it('throws at startup when the prebuilt schema holds a scalar that is not registered', async () => {
    const prebuilt = pricePrebuilt(await computeGraphqlPrebuiltHash('/graphql', [PriceResolver]));
    const child = graphql({ path: '/graphql', resolvers: [PriceResolver] });

    await expect(child.realize(createServiceResolver(prebuilt))).rejects.toThrow(
      'GraphQL scalar Cents is in the schema and is not registered. Add the scalar to the endpoint, graphql({ scalars: [...] }), and run `zelt build` again.',
    );
  });

  const clockSchema = (sdl: string) => ({ sdl });

  @Resolver()
  class ClockResolver {
    @Query()
    now(): string {
      return '2026-01-01T00:00:00Z';
    }
  }

  it.each([
    [
      'a field uses',
      'scalar DateTime\n\ntype Query {\n  now: DateTime!\n}\n',
      { data: { now: '2026-01-01T00:00:00Z' } },
    ],
    [
      'no field uses',
      'scalar DateTime\n\ntype Query {\n  now: String!\n}\n',
      { data: { now: '2026-01-01T00:00:00Z' } },
    ],
  ])(
    'starts a schema-first endpoint whose SDL declares a scalar that %s',
    async (_label, sdl, expected) => {
      const prebuilt: ZeltPrebuilt = {
        version: 1,
        features: {
          graphql: {
            graphql: {
              runtime: {
                schemaSdl: sdl,
                bindings: { Query: { now: { resolver: 'ClockResolver', method: 'now' } } },
              },
              resolversHash: await computeGraphqlPrebuiltHash('/graphql', [ClockResolver]),
            },
          },
        },
      };
      const app = createApp([
        http({
          controllers: [],
          children: [
            graphql({ path: '/graphql', resolvers: [ClockResolver], schema: clockSchema(sdl) }),
          ],
        }),
      ]);
      const running = await app.createRuntime({ prebuilt });
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ now }' }),
      });

      await expect(response.json()).resolves.toEqual(expected);
    },
  );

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
      async use(next: Next<string>, req = request()): Promise<undefined> {
        await Promise.resolve();
        await next(req.header('X-Request-Id') ?? '');
        return undefined;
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
    run: (request: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
  ) => {
    const resolversHash = await computeGraphqlPrebuiltHash('/graphql', [UserResolver]);
    const prebuilt: ZeltPrebuilt = {
      version: 1,
      features: {
        graphql: {
          graphql: {
            runtime: {
              schemaSdl:
                'type Query { user: UserPublic byInt(value: Int!): UserPublic broken: UserPublic! } type Mutation { createUser: UserPublic } type UserPublic { id: ID! name: String! }',
              bindings: {
                Query: {
                  user: { resolver: 'UserResolver', method: 'user' },
                  byInt: { resolver: 'UserResolver', method: 'user' },
                  broken: { resolver: 'UserResolver', method: 'missing' },
                },
                Mutation: { createUser: { resolver: 'UserResolver', method: 'createUser' } },
              },
            },
            resolversHash,
          },
        },
      },
    };
    const running = await createApp([
      http({ children: [graphql({ path: '/graphql', resolvers: [UserResolver] })] }),
    ]).createRuntime({ prebuilt });
    try {
      await run((path, init) => running.http.request(path, init));
    } finally {
      await running.shutdown();
    }
  };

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

  it('distinguishes GraphQL request validation errors from execution errors', async () => {
    await withEndpoint(async (request) => {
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
    });
  });
});
