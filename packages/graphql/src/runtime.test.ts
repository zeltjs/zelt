import type { ZeltPrebuilt } from '@zeltjs/core';
import { createApp, http } from '@zeltjs/core';
import * as v from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import {
  createGraphqlExecutor,
  executeGraphqlRequest,
  parseGraphqlPrebuiltEntry,
} from './graphql-runtime.lib';
import {
  args,
  computeGraphqlPrebuiltHash,
  gqlScalar,
  graphql,
  Query,
  ResolveField,
  Resolver,
} from './index';

type ViewerPublic = {
  readonly id: string;
};

@Resolver()
class RuntimeViewerResolver {
  constructor() {
    Reflect.get(globalThis, '__zeltGraphqlRuntimeEvents')?.push('resolver');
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

describe('executeGraphqlRequest', () => {
  it('shares pending initialization but retries after failure and retains successful instances', async () => {
    let attempts = 0;
    const execute = createGraphqlExecutor({
      runtime,
      resolvers: [RuntimeViewerResolver],
      resolveResolver: async () => {
        const attempt = ++attempts;
        await Promise.resolve();
        if (attempt === 1) throw new Error('Initialization unavailable');
        return new RuntimeViewerResolver();
      },
    });
    const failed = await Promise.all([
      execute({ query: '{ viewer { id } }' }),
      execute({ query: '{ viewer { id } }' }),
    ]);
    expect(attempts).toBe(1);
    for (const result of failed)
      expect(result.errors?.[0]?.message).toBe('Initialization unavailable');
    const recovered = await Promise.all([
      execute({ query: '{ viewer { id } }' }),
      execute({ query: '{ viewer { id } }' }),
    ]);
    expect(attempts).toBe(2);
    for (const result of recovered) expect(result).toEqual({ data: { viewer: { id: 'viewer' } } });
    await execute({ query: '{ viewer { id } }' });
    expect(attempts).toBe(2);
  });
  it('executes generated bindings without TypeScript type analysis at runtime', async () => {
    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [RuntimeViewerResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ viewer { id posts } }' },
    });

    expect(result).toEqual({
      data: {
        viewer: {
          id: 'viewer',
          posts: ['first'],
        },
      },
    });
  });
});

type StockStatus = 'in_stock' | 'low_stock';

@Resolver()
class EnumRuntimeResolver {
  @Query()
  stockStatus(): StockStatus {
    return 'low_stock';
  }

  @ResolveField()
  status(_parent: ViewerPublic): StockStatus {
    return 'in_stock';
  }
}

const enumRuntime = {
  schemaSdl: `type Query {
  stockStatus: StockStatus!
  viewer: ViewerPublic!
}

type ViewerPublic {
  id: String!
  status: StockStatus!
}

enum StockStatus {
  IN_STOCK
  LOW_STOCK
}
`,
  bindings: {
    Query: {
      stockStatus: { resolver: 'EnumRuntimeResolver', method: 'stockStatus' },
      viewer: { resolver: 'RuntimeViewerResolver', method: 'viewer' },
    },
    ViewerPublic: {
      status: { resolver: 'EnumRuntimeResolver', method: 'status' },
    },
  },
  enumFields: {
    Query: {
      stockStatus: { in_stock: 'IN_STOCK', low_stock: 'LOW_STOCK' },
    },
    ViewerPublic: {
      status: { in_stock: 'IN_STOCK', low_stock: 'LOW_STOCK' },
    },
  },
} satisfies GeneratedGraphqlRuntime;

describe('executeGraphqlRequest enum conversion', () => {
  it('converts enum values on root fields and bound field resolvers', async () => {
    const result = await executeGraphqlRequest({
      runtime: enumRuntime,
      resolvers: [EnumRuntimeResolver, RuntimeViewerResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ stockStatus viewer { status } }' },
    });

    expect(result).toEqual({
      data: {
        stockStatus: 'LOW_STOCK',
        viewer: { status: 'IN_STOCK' },
      },
    });
  });

  it('converts enum values inside array returns', async () => {
    const arrayEnumRuntime = {
      schemaSdl: `type Query {
  allStatuses: [StockStatus!]!
}

enum StockStatus {
  IN_STOCK
  LOW_STOCK
}
`,
      bindings: {
        Query: {
          allStatuses: { resolver: 'ArrayEnumResolver', method: 'allStatuses' },
        },
      },
      enumFields: {
        Query: {
          allStatuses: { in_stock: 'IN_STOCK', low_stock: 'LOW_STOCK' },
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class ArrayEnumResolver {
      @Query()
      allStatuses(): readonly StockStatus[] {
        return ['in_stock', 'low_stock'];
      }
    }

    const result = await executeGraphqlRequest({
      runtime: arrayEnumRuntime,
      resolvers: [ArrayEnumResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ allStatuses }' },
    });

    expect(result).toEqual({ data: { allStatuses: ['IN_STOCK', 'LOW_STOCK'] } });
  });

  it('converts enum values on plain object properties without bindings', async () => {
    const plainEnumRuntime = {
      schemaSdl: `type Query {
  viewer: ViewerPublic!
}

type ViewerPublic {
  id: String!
  status: StockStatus!
}

enum StockStatus {
  IN_STOCK
  LOW_STOCK
}
`,
      bindings: {
        Query: {
          viewer: { resolver: 'PlainEnumResolver', method: 'viewer' },
        },
      },
      enumFields: {
        ViewerPublic: {
          status: { in_stock: 'IN_STOCK', low_stock: 'LOW_STOCK' },
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class PlainEnumResolver {
      @Query()
      viewer(): ViewerPublic & { status: StockStatus } {
        return { id: 'viewer', status: 'low_stock' };
      }
    }

    const result = await executeGraphqlRequest({
      runtime: plainEnumRuntime,
      resolvers: [PlainEnumResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ viewer { id status } }' },
    });

    expect(result).toEqual({ data: { viewer: { id: 'viewer', status: 'LOW_STOCK' } } });
  });
});

const RuntimeMoneyScalar = gqlScalar('Money', {
  serialize: (value: { readonly cents: number }) => value.cents,
});

type RuntimeSearchResult =
  | { readonly productId: string; readonly name: string }
  | { readonly categoryId: string; readonly label: string };

describe('executeGraphqlRequest scalar and union output', () => {
  it('serializes custom scalar values through the registered scalar codec', async () => {
    const scalarRuntime = {
      schemaSdl: `scalar Money

type Query {
  price: PricePublic!
}

type PricePublic {
  amount: Money!
}
`,
      bindings: {
        Query: {
          price: { resolver: 'ScalarRuntimeResolver', method: 'price' },
        },
      },
      scalarNames: ['Money'],
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class ScalarRuntimeResolver {
      @Query()
      price(): { readonly amount: { readonly cents: number } } {
        return { amount: { cents: 1299 } };
      }
    }

    const result = await executeGraphqlRequest({
      runtime: scalarRuntime,
      resolvers: [ScalarRuntimeResolver],
      scalars: [RuntimeMoneyScalar],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ price { amount } }' },
    });

    expect(result).toEqual({ data: { price: { amount: 1299 } } });
  });

  const moneySchema = {
    schemaSdl: 'scalar Money\n\ntype Query {\n  price: Money!\n}\n',
    bindings: {},
    scalarNames: ['Money'],
  } satisfies GeneratedGraphqlRuntime;

  it.each([
    ['left out', {}],
    ['empty', { scalars: [] }],
  ])('refuses a manifest that lists a scalar when the scalars are %s', (_label, registration) => {
    expect(() =>
      createGraphqlExecutor({
        runtime: moneySchema,
        resolvers: [],
        resolveResolver: (resolver) => new resolver() as object,
        ...registration,
      }),
    ).toThrow(
      'GraphQL scalar Money is in the schema and is not registered. Add the scalar to the endpoint, graphql({ scalars: [...] }), and run `zelt build` again.',
    );
  });

  it('refuses two registered scalars of one name', () => {
    expect(() =>
      createGraphqlExecutor({
        runtime: moneySchema,
        resolvers: [],
        scalars: [RuntimeMoneyScalar, gqlScalar('money', { serialize: (value: number) => value })],
        resolveResolver: (resolver) => new resolver() as object,
      }),
    ).toThrow(
      'GraphQL scalar Money is registered twice (Money and money). A schema holds one scalar of a name: register one of them in graphql({ scalars: [...] }).',
    );
  });

  it.each([
    ['left out', {}],
    ['empty', { scalars: [] }],
    ['given', { scalars: [RuntimeMoneyScalar] }],
  ])(
    'leaves a scalar the manifest does not list as the SDL declares it when the scalars are %s',
    async (_label, registration) => {
      class DeclaredScalarResolver {
        price(): { readonly cents: number } {
          return { cents: 1299 };
        }
      }
      const execute = createGraphqlExecutor({
        runtime: {
          schemaSdl: moneySchema.schemaSdl,
          bindings: { Query: { price: { resolver: 'DeclaredScalarResolver', method: 'price' } } },
        },
        resolvers: [DeclaredScalarResolver],
        resolveResolver: (resolver) => new resolver() as object,
        ...registration,
      });

      expect(await execute({ query: '{ price }' })).toEqual({ data: { price: { cents: 1299 } } });
    },
  );

  it('ignores a registered scalar the schema does not publish', async () => {
    const execute = createGraphqlExecutor({
      runtime: { schemaSdl: 'type Query {\n  ok: Boolean\n}\n', bindings: {} },
      resolvers: [],
      scalars: [RuntimeMoneyScalar],
      resolveResolver: (resolver) => new resolver() as object,
    });

    expect(await execute({ query: '{ ok }' })).toEqual({ data: { ok: null } });
  });

  it('resolves named object unions from object field sets without requiring __typename', async () => {
    const unionRuntime = {
      schemaSdl: `type Query {
  search: [SearchResult!]!
}

union SearchResult = ProductSearchResult | CategorySearchResult

type ProductSearchResult {
  productId: String!
  name: String!
}

type CategorySearchResult {
  categoryId: String!
  label: String!
}
`,
      bindings: {
        Query: {
          search: { resolver: 'UnionRuntimeResolver', method: 'search' },
        },
      },
      unions: {
        SearchResult: {
          ProductSearchResult: ['productId', 'name'],
          CategorySearchResult: ['categoryId', 'label'],
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class UnionRuntimeResolver {
      @Query()
      search(): readonly RuntimeSearchResult[] {
        return [
          { productId: 'p1', name: 'Keyboard' },
          { categoryId: 'c1', label: 'Accessories' },
        ];
      }
    }

    const result = await executeGraphqlRequest({
      runtime: unionRuntime,
      resolvers: [UnionRuntimeResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: {
        query: `{
          search {
            ... on ProductSearchResult { productId name }
            ... on CategorySearchResult { categoryId label }
          }
        }`,
      },
    });

    expect(result).toEqual({
      data: {
        search: [
          { productId: 'p1', name: 'Keyboard' },
          { categoryId: 'c1', label: 'Accessories' },
        ],
      },
    });
  });
});

describe('GraphQL request payload', () => {
  it('treats null variables and operationName as absent', async () => {
    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [RuntimeViewerResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ viewer { id } }', variables: null, operationName: null },
    });

    expect(result).toEqual({ data: { viewer: { id: 'viewer' } } });
  });
});

describe('createGraphqlExecutor validation rules', () => {
  it.each(['development', 'production'])(
    'rejects introspection with the shared GraphQL rule in %s',
    async (nodeEnv) => {
      vi.stubEnv('NODE_ENV', nodeEnv);
      try {
        const { NoSchemaIntrospectionCustomRule } = await import('graphql');
        const execute = createGraphqlExecutor({
          runtime,
          resolvers: [RuntimeViewerResolver],
          resolveResolver: () => new RuntimeViewerResolver(),
          validationRules: [NoSchemaIntrospectionCustomRule],
        });

        const result = await execute({ query: '{ __schema { queryType { name } } }' });

        expect(result.errors?.map((error) => error.message)).toContainEqual(
          expect.stringContaining('introspection'),
        );
        expect(result.data).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it('applies custom validation rules to reject queries', async () => {
    const { GraphQLError: GQLError } = await import('graphql');
    const rejectAll: import('graphql').ValidationRule = (ctx) => ({
      OperationDefinition: () => {
        ctx.reportError(new GQLError('blocked by custom rule'));
      },
    });

    const execute = createGraphqlExecutor({
      runtime,
      resolvers: [RuntimeViewerResolver],
      resolveResolver: (resolver) => new resolver() as object,
      validationRules: [rejectAll],
    });

    const result = await execute({ query: '{ viewer { id } }' });
    expect(result.errors?.[0]?.message).toBe('blocked by custom rule');
    expect(result.data).toBeUndefined();
  });
});

describe('executeGraphqlRequest enum input args', () => {
  it('passes GraphQL enum arg value through args to the resolver', async () => {
    const StatusInput = v.object({ status: v.string() });

    @Resolver()
    class EnumInputResolver {
      @Query()
      itemByStatus(input = args(StatusInput)): { status: string } {
        return { status: input.status };
      }
    }

    const enumInputRuntime = {
      schemaSdl: `type Query {
  itemByStatus(status: StockStatus!): ItemResult!
}

type ItemResult {
  status: String!
}

enum StockStatus {
  IN_STOCK
  LOW_STOCK
}
`,
      bindings: {
        Query: {
          itemByStatus: { resolver: 'EnumInputResolver', method: 'itemByStatus' },
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    const result = await executeGraphqlRequest({
      runtime: enumInputRuntime,
      resolvers: [EnumInputResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ itemByStatus(status: IN_STOCK) { status } }' },
    });

    expect(result).toEqual({
      data: { itemByStatus: { status: 'IN_STOCK' } },
    });
  });
});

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
    Reflect.set(globalThis, '__zeltGraphqlRuntimeEvents', events);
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

describe('the scalars a prebuilt manifest lists', () => {
  const entry = (runtime: object): unknown => ({
    runtime: { schemaSdl: '', bindings: {}, ...runtime },
    resolversHash: 'hash',
  });

  it('are kept through the prebuilt boundary', () => {
    const parsed = parseGraphqlPrebuiltEntry(entry({ scalarNames: ['Cents', 'Sku'] }));

    expect(parsed?.runtime.scalarNames).toEqual(['Cents', 'Sku']);
  });

  it('are none for a manifest without the list', () => {
    const parsed = parseGraphqlPrebuiltEntry(entry({}));

    expect(parsed?.runtime).toEqual({ schemaSdl: '', bindings: {} });
  });

  it.each([[{ Cents: true }], [['Cents', 1]], ['Cents']])(
    'reject a manifest whose list is %j',
    (scalarNames) => {
      expect(parseGraphqlPrebuiltEntry(entry({ scalarNames }))).toBeUndefined();
    },
  );
});
