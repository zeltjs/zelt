import * as v from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import { args, gqlScalar, Query, Resolver } from '../../index';
import type { GeneratedGraphqlRuntime } from '../prebuilt/manifest.types';
import { createGraphqlExecutor, executeGraphqlRequest } from './main';

type ViewerPublic = {
  readonly posts: readonly string[];
  readonly status: StockStatus;
  readonly id: string;
};

@Resolver()
class RuntimeViewerResolver {
  @Query()
  viewer(): ViewerPublic {
    return { id: 'viewer', posts: ['first'], status: 'in_stock' };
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
  },
  enums: { StockStatus: ['in_stock', 'low_stock'] },
} satisfies GeneratedGraphqlRuntime;

describe('executeGraphqlRequest enum conversion', () => {
  it('converts enum values on root fields and nested properties', async () => {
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
      enums: { StockStatus: ['in_stock', 'low_stock'] },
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
      enums: { StockStatus: ['in_stock', 'low_stock'] },
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class PlainEnumResolver {
      @Query()
      viewer(): ViewerPublic & { status: StockStatus } {
        return { id: 'viewer', posts: [], status: 'low_stock' };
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
  | {
      __typename: 'ProductSearchResult';
      readonly productId: string;
      readonly name: string;
    }
  | {
      __typename: 'CategorySearchResult';
      readonly categoryId: string;
      readonly label: string;
    };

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
      scalars: {
        Money: RuntimeMoneyScalar,
      },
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
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ price { amount } }' },
    });

    expect(result).toEqual({ data: { price: { amount: 1299 } } });
  });

  it('resolves union members from explicit __typename values', async () => {
    const unionRuntime = {
      typeChecks: { ProductSearchResult: 'typename', CategorySearchResult: 'typename' },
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
    } satisfies GeneratedGraphqlRuntime;

    @Resolver()
    class UnionRuntimeResolver {
      @Query()
      search(): readonly RuntimeSearchResult[] {
        return [
          { __typename: 'ProductSearchResult', productId: 'p1', name: 'Keyboard' },
          { __typename: 'CategorySearchResult', categoryId: 'c1', label: 'Accessories' },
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

describe('field arguments', () => {
  const GetUserInput = v.object({
    id: v.pipe(v.string(), v.minLength(1)),
  });

  type UserPublic = {
    readonly id: string;
    readonly name: string;
  };

  @Resolver()
  class ArgsUserResolver {
    @Query()
    user(input = args(GetUserInput)): UserPublic {
      return { id: input.id, name: `name-${input.id}` };
    }
  }

  const runtime = {
    schemaSdl: `type Query {
  user(id: String!): UserPublic!
}

type UserPublic {
  id: String!
  name: String!
}
`,
    bindings: {
      Query: {
        user: { resolver: 'ArgsUserResolver', method: 'user' },
      },
    },
  } satisfies GeneratedGraphqlRuntime;

  describe('executeGraphqlRequest with field args', () => {
    it('passes GraphQL field args to args in the resolver', async () => {
      const result = await executeGraphqlRequest({
        runtime,
        resolvers: [ArgsUserResolver],
        resolveResolver: (resolver) => new resolver() as object,
        request: { query: '{ user(id: "user-7") { id name } }' },
      });

      expect(result).toEqual({
        data: {
          user: { id: 'user-7', name: 'name-user-7' },
        },
      });
    });

    it('surfaces validation failure as a GraphQL error', async () => {
      const result = await executeGraphqlRequest({
        runtime,
        resolvers: [ArgsUserResolver],
        resolveResolver: (resolver) => new resolver() as object,
        request: { query: '{ user(id: "") { id name } }' },
      });

      expect(result.data).toBeNull();
      expect(result.errors?.[0]?.message).toMatch(/validation failed/i);
    });

    it('exposes validation issues through GraphQL error extensions', async () => {
      const execute = createGraphqlExecutor({
        runtime,
        resolvers: [ArgsUserResolver],
        resolveResolver: (resolver) => new resolver() as object,
      });

      const ok = await execute({ query: '{ user(id: "user-1") { id } }' });
      expect(ok).toEqual({ data: { user: { id: 'user-1' } } });

      const failed = await execute({ query: '{ user(id: "") { id } }' });
      const extensions = failed.errors?.[0]?.extensions;
      expect(extensions?.['code']).toBe('GRAPHQL_ARGS_VALIDATION_FAILED');
      expect(Array.isArray(extensions?.['issues'])).toBe(true);
    });
  });
});

it.each([
  ['type Query { missing: String }', {}, 'binding missing for Query.missing'],
  [
    'type Query { ok: String }',
    { Query: { extra: { resolver: 'Test', method: 'extra' } } },
    'Query.extra',
  ],
  ['schema { query: Root } type Root { item: String }', {}, 'root types'],
  ['type Mutation { save: String }', {}, 'Query root type'],
] as const)(
  'rejects inconsistent root operations before execution for %s',
  (schemaSdl, bindings, reason) => {
    expect(() =>
      createGraphqlExecutor({
        runtime: { schemaSdl, bindings },
        resolvers: [],
        resolveResolver: () => ({}),
      }),
    ).toThrow(reason);
  },
);

describe('executeGraphqlRequest union containing a model type', () => {
  it('unboxes OutputData before resolving model fields on a union member', async () => {
    @Resolver()
    class UnionModelResolver {
      @Query()
      item() {
        return { __typename: 'Account', id: 'acc-1' };
      }

      loadAccount(parent: { readonly id: string }) {
        return { id: parent.id, label: `Account ${parent.id}` };
      }
    }

    const unionModelRuntime = {
      schemaSdl: `type Query {
  item: SearchResult!
}

union SearchResult = Account | Note

type Account {
  id: ID!
  label: String!
}

type Note {
  text: String!
}
`,
      bindings: {
        Query: {
          item: { resolver: 'UnionModelResolver', method: 'item' },
        },
      },
      modelFields: {},
      typeChecks: {
        Account: 'typename',
        Note: 'typename',
      },
      models: {
        Account: {
          kind: 'grouped',
          properties: [
            {
              name: 'id',
              visibility: 'public',
              optional: false,
              value: {
                type: { kind: 'scalar', name: 'ID' },
                nullable: false,
                undefinable: false,
              },
            },
            {
              name: 'label',
              visibility: 'public',
              optional: false,
              value: {
                type: { kind: 'scalar', name: 'string' },
                nullable: false,
                undefinable: false,
              },
            },
          ],
          providers: [
            {
              mode: 'single',
              invocation: { resolver: 'UnionModelResolver', method: 'loadAccount' },
              dependencies: ['id'],
              outputs: ['label'],
            },
          ],
        },
      },
    } satisfies GeneratedGraphqlRuntime;

    const result = await executeGraphqlRequest({
      runtime: unionModelRuntime,
      resolvers: [UnionModelResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ item { ... on Account { id label } } }' },
    });

    expect(result).toEqual({
      data: {
        item: { id: 'acc-1', label: 'Account acc-1' },
      },
    });
  });
});
