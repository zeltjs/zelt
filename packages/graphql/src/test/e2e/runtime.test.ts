import type { ZeltPrebuilt } from '@zeltjs/core';
import { createApp, http } from '@zeltjs/core';
import { describe, expect, it } from 'vitest';
import type { GeneratedGraphqlRuntime } from '../../index';
import { computeGraphqlPrebuiltHash, graphql, Query, ResolveField, Resolver } from '../../index';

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
  it('resolves the generated runtime from the prebuilt module during HTTP runtime creation, then handles requests', async () => {
    const events: string[] = [];
    type ViewerPublic = {
      readonly id: string;
    };

    @Resolver()
    class RuntimeViewerResolver {
      constructor() {
        events.push('resolver');
      }

      @Query()
      viewer(): ViewerPublic {
        return { id: 'viewer' };
      }

      @ResolveField()
      posts(_parent: ViewerPublic): readonly string[] {
        return ['first'];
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
        ViewerPublic: {
          posts: { resolver: 'RuntimeViewerResolver', method: 'posts' },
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
