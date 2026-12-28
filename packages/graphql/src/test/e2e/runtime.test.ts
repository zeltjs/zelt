import type { ZeltPrebuilt } from '@zeltjs/core';
import { Controller, createApp, http, Middleware, Post, response } from '@zeltjs/core';
import { describe, expect, it } from 'vitest';
import type { GeneratedGraphqlRuntime } from '../../index';
import {
  computeGraphqlPrebuiltHash,
  executeGraphqlRequest,
  graphql,
  Query,
  Resolver,
} from '../../index';

const toGraphqlPrebuilt = async (
  path: string,
  resolvers: readonly (new (...args: never[]) => object)[],
  runtimeManifest: GeneratedGraphqlRuntime,
): Promise<ZeltPrebuilt> => {
  const resolversHash = await computeGraphqlPrebuiltHash(path, resolvers);
  return {
    version: 1,
    features: {
      graphql: {
        graphql: {
          runtime: runtimeManifest,
          resolversHash,
        },
      },
    },
  };
};

describe('graphql HTTP runtime', () => {
  it('applies a parent restriction to GraphQL but not its HTTP sibling', async () => {
    @Resolver()
    class Viewer {
      @Query()
      name() {
        return 'Ada';
      }
    }
    @Middleware
    class Deny {
      use() {
        return response().status(403).json({ code: 'DENIED' });
      }
    }
    @Controller('/graphql')
    class Health {
      @Post('/health')
      check() {
        return { ok: true };
      }
    }
    const prebuilt = await toGraphqlPrebuilt('/graphql', [Viewer], {
      schemaSdl: 'type Query { name: String! }',
      bindings: { Query: { name: { resolver: 'Viewer', method: 'name' } } },
    });
    const running = await createApp([
      http({
        children: [
          http({
            middlewares: [Deny],
            children: [graphql({ path: '/graphql', resolvers: [Viewer] })],
          }),
          http({ controllers: [Health] }),
        ],
      }),
    ]).createRuntime({ prebuilt });
    try {
      const health = await running.http.request('/graphql/health', { method: 'POST' });
      expect(await health.json()).toEqual({ ok: true });
      const result = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ name }' }),
      });
      expect(result.status).toBe(403);
      expect(await result.json()).toEqual({ code: 'DENIED' });
    } finally {
      await running.shutdown();
    }
  });

  it('resolves the generated runtime from the prebuilt module during HTTP runtime creation, then handles requests', async () => {
    const events: string[] = [];
    type ViewerPublic = {
      readonly id: string;
      readonly posts: readonly string[];
    };

    @Resolver()
    class RuntimeViewerResolver {
      constructor() {
        events.push('resolver');
      }

      @Query()
      viewer(): ViewerPublic {
        return { id: 'viewer', posts: ['first'] };
      }
    }

    const runtime = {
      schemaSdl: `type Query {
  viewer: ViewerPublic!
}

type ViewerPublic {
  id: String!
  posts: [String!]!
}
`,
      bindings: {
        Query: {
          viewer: { resolver: 'RuntimeViewerResolver', method: 'viewer' },
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    const app = createApp([
      http({
        controllers: [],
        children: [graphql({ path: '/graphql', resolvers: [RuntimeViewerResolver] })],
      }),
    ]);

    const prebuilt = await toGraphqlPrebuilt('/graphql', [RuntimeViewerResolver], runtime);
    const running = await app.createRuntime({ prebuilt });
    expect(events).toEqual(['resolver']);

    const response = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ viewer { id posts } }' }),
    });

    await expect(response.json()).resolves.toEqual({
      data: {
        viewer: {
          id: 'viewer',
          posts: ['first'],
        },
      },
    });

    const nullFieldsResponse = await running.http.request('/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: '{ viewer { id } }', variables: null, operationName: null }),
    });
    expect(nullFieldsResponse.status).toBe(200);
    await expect(nullFieldsResponse.json()).resolves.toEqual({
      data: { viewer: { id: 'viewer' } },
    });
  });

  it('keeps GraphQL execution state isolated between runtimes of the same app', async () => {
    const isolationRuntime = {
      schemaSdl: `type Query {\n  seq: Float!\n}\n`,
      bindings: { Query: { seq: { resolver: 'SeqResolver', method: 'seq' } } },
    } satisfies GeneratedGraphqlRuntime;

    let instanceSeq = 0;
    @Resolver()
    class SeqResolver {
      private readonly instanceNumber = ++instanceSeq;

      @Query()
      seq(): number {
        return this.instanceNumber;
      }
    }

    const app = createApp([
      http({
        controllers: [],
        children: [graphql({ path: '/graphql', resolvers: [SeqResolver] })],
      }),
    ]);

    const prebuilt = await toGraphqlPrebuilt('/graphql', [SeqResolver], isolationRuntime);
    const first = await app.createRuntime({ prebuilt });
    const second = await app.createRuntime({ prebuilt });

    const querySeq = async (runtime: typeof first): Promise<unknown> => {
      const response = await runtime.http.request('/graphql', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{ seq }' }),
      });
      const payload: { data?: { seq?: unknown } } = await response.json();
      return payload.data?.seq;
    };

    // Each runtime must keep executing with its own resolver instances even
    // after another runtime was created from the same app definition.
    await expect(querySeq(second)).resolves.toBe(2);
    await expect(querySeq(first)).resolves.toBe(1);
  });
});

it('lets GraphQL resolve object methods on the original parent', async () => {
  class Viewer {
    #id = 'v';
    profile() {
      return { id: this.#id };
    }
  }
  @Resolver()
  class Profiles {
    @Query()
    viewer() {
      return new Viewer();
    }
  }
  const resolvers = [Profiles];
  const runtime = {
    schemaSdl: 'type Query {viewer:Viewer!} type Viewer {profile:Profile!} type Profile {id:ID!}',
    bindings: { Query: { viewer: { resolver: 'Profiles', method: 'viewer' } } },
  };
  const prebuilt = await toGraphqlPrebuilt('/graphql', resolvers, runtime);
  const app = await createApp([
    http({ children: [graphql({ path: '/graphql', resolvers })] }),
  ]).createRuntime({ prebuilt });
  try {
    const query = '{viewer{profile{id}}}';
    const response = await app.http.request(`/graphql?query=${encodeURIComponent(query)}`);
    expect(await response.json()).toEqual({ data: { viewer: { profile: { id: 'v' } } } });
  } finally {
    await app.shutdown();
  }
});

it('does not assimilate a synchronous resolver instance with a then method', async () => {
  class Status {
    // biome-ignore lint/suspicious/noThenProperty: This is the resolver method selected by the query.
    then(...args: unknown[]) {
      if (args.length) throw new Error('resolver instance was awaited');
      return 'ok';
    }
  }
  const result = await executeGraphqlRequest({
    runtime: {
      schemaSdl: 'type Query { status:String! }',
      bindings: { Query: { status: { resolver: 'Status', method: 'then', resultMode: 'sync' } } },
    },
    resolvers: [Status],
    resolveResolver: () => new Status(),
    request: { query: '{status}' },
  });
  expect(result).toEqual({ data: { status: 'ok' } });
});
