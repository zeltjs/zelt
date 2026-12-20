import { describe, expect, it } from 'vitest';
import {
  executeGraphqlRequest,
  Mutation,
  Query,
  Relation,
  Resolver,
  readGraphqlArgs,
} from '../../index';
import { tsconfig } from '../../test/fixtures/tsconfig';
import { generateSchemaFirstGraphqlRuntimeForResolvers } from './codegen';

type Product = {
  readonly id: string;
  readonly name: string;
};

@Resolver()
class SchemaFirstStorefrontResolver {
  @Query()
  product(input = readGraphqlArgs<{ readonly id: string }>()): Product {
    return { id: input.id, name: 'Desk Lamp' };
  }
}

@Resolver()
class SchemaFirstNamedStorefrontResolver {
  @Query('product')
  findProduct(input = readGraphqlArgs<{ readonly id: string }>()): Product {
    return { id: input.id, name: 'Desk Lamp' };
  }
}

describe('schema-first GraphQL runtime generation', () => {
  const schemaSdl = `type Query {
  product(id: ID!): Product
}

type Product {
  id: ID!
  name: String!
}
`;

  it('builds a runtime manifest from SDL and resolver metadata', async () => {
    const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(
      [SchemaFirstStorefrontResolver],
      { schemaSdl, tsconfig },
    );

    expect(runtime).toEqual({
      schemaSdl,
      bindings: {
        Query: {
          product: { resolver: 'SchemaFirstStorefrontResolver', method: 'product' },
        },
      },
    });

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [SchemaFirstStorefrontResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ product(id: "p_lamp") { id name } }' },
    });

    expect(result).toEqual({
      data: {
        product: { id: 'p_lamp', name: 'Desk Lamp' },
      },
    });
  });

  it('binds explicit decorator field names without changing the method name', async () => {
    const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(
      [SchemaFirstNamedStorefrontResolver],
      { schemaSdl, tsconfig },
    );

    expect(runtime.bindings['Query']?.['product']).toEqual({
      resolver: 'SchemaFirstNamedStorefrontResolver',
      method: 'findProduct',
    });
  });

  it('fails clearly when a root method does not match the schema field', async () => {
    @Resolver()
    class MismatchedResolver {
      @Query()
      missing(): Product {
        return { id: 'p_lamp', name: 'Desk Lamp' };
      }
    }

    await expect(
      generateSchemaFirstGraphqlRuntimeForResolvers([MismatchedResolver], { schemaSdl, tsconfig }),
    ).rejects.toThrow('Schema-first unexpected resolver binding for Query.missing');
  });

  it('fails when an SDL query field has no resolver binding', async () => {
    const schemaWithMissingQuery = `type Query {
  product(id: ID!): Product
  viewer: Product
}

type Product {
  id: ID!
  name: String!
}
`;

    await expect(
      generateSchemaFirstGraphqlRuntimeForResolvers([SchemaFirstStorefrontResolver], {
        schemaSdl: schemaWithMissingQuery,
        tsconfig,
      }),
    ).rejects.toThrow('Schema-first resolver binding missing for Query.viewer');
  });

  it('fails when an SDL mutation field has no resolver binding', async () => {
    const schemaWithMissingMutation = `type Query {
  product(id: ID!): Product
}

type Mutation {
  renameProduct(id: ID!, name: String!): Product
}

type Product {
  id: ID!
  name: String!
}
`;

    await expect(
      generateSchemaFirstGraphqlRuntimeForResolvers([SchemaFirstStorefrontResolver], {
        schemaSdl: schemaWithMissingMutation,
        tsconfig,
      }),
    ).rejects.toThrow('Schema-first resolver binding missing for Mutation.renameProduct');
  });

  it('allows object type fields without explicit resolver bindings', async () => {
    type ProductWithDescription = Product & {
      readonly description: string;
    };

    @Resolver()
    class ProductFieldDefaultResolver {
      @Query()
      product(input = readGraphqlArgs<{ readonly id: string }>()): ProductWithDescription {
        return { id: input.id, name: 'Desk Lamp', description: 'Adjustable task light' };
      }
    }

    const schemaWithObjectField = `type Query {
  product(id: ID!): Product
}

type Product {
  id: ID!
  name: String!
  description: String!
}
`;

    const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(
      [ProductFieldDefaultResolver],
      { schemaSdl: schemaWithObjectField, tsconfig },
    );

    expect(runtime.bindings).not.toHaveProperty('Product');

    const result = await executeGraphqlRequest({
      runtime,
      resolvers: [ProductFieldDefaultResolver],
      resolveResolver: (resolver) => new resolver() as object,
      request: { query: '{ product(id: "p_lamp") { id name description } }' },
    });

    expect(result).toEqual({
      data: {
        product: {
          id: 'p_lamp',
          name: 'Desk Lamp',
          description: 'Adjustable task light',
        },
      },
    });
  });
});

@Resolver()
class MixedOperationsResolver {
  @Relation()
  @Query()
  name(_parent: Pick<Product, 'id'>): string {
    return 'name';
  }
}
it('rejects model-only decorators even after a supported decorator', async () => {
  const schemaSdl = 'type Query { name: String }';
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([MixedOperationsResolver], {
      schemaSdl,
      tsconfig,
    }),
  ).rejects.toThrow('Only one GraphQL operation decorator');
});
it('requires an own binding for prototype-named root fields', async () => {
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([], {
      schemaSdl: 'type Query { toString: String constructor: String }',
      tsconfig,
    }),
  ).rejects.toThrow('Schema-first resolver binding missing for Query.toString');
});

it('requires a binding for nullable extended fields', async () => {
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([SchemaFirstStorefrontResolver], {
      schemaSdl: 'type Query { product: String } extend type Query { extra: String }',
      tsconfig,
    }),
  ).rejects.toThrow('resolver binding missing for Query.extra');
});

it('rejects ambiguous operation decorators in schema-first resolvers', async () => {
  @Resolver()
  class Both {
    @Query()
    @Mutation()
    item() {
      return 'item';
    }
  }
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([Both], {
      schemaSdl: 'type Query { item: String }',
      tsconfig,
    }),
  ).rejects.toThrow('Only one GraphQL operation decorator');
});
@Resolver()
class DefaultResolver {
  @Query('default') lookup() {
    return 'ok';
  }
}
it('binds GraphQL names independently of TypeScript helper generation', async () => {
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers([DefaultResolver], {
    schemaSdl: 'type Query { default: String! }',
    tsconfig,
  });
  expect(runtime.bindings.Query?.['default']?.method).toBe('lookup');
});
