import { runInNewContext } from 'node:vm';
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
import { renderSchemaFirstResolverChecks } from './checks/codegen';
import { generateSchemaFirstGraphqlRuntimeForResolvers } from './codegen';
import { renderSchemaFirstCodegen } from './types/codegen';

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
          product: {
            resolver: 'SchemaFirstStorefrontResolver',
            method: 'product',
            resultMode: 'sync',
          },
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
      resultMode: 'sync',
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
  expect(runtime.bindings['Query']?.['default']?.method).toBe('lookup');
});

it.each([
  ['Status', 'enum Status { OPEN CLOSED } type Query { product: Status! }'],
  ['Result', 'type Product { id: ID! } union Result = Product type Query { product: Result! }'],
  [
    'Node',
    'interface Node { id: ID! } type Product implements Node { id: ID! } type Query { product: Node! }',
  ],
  ['Time', 'scalar Time type Query { product: Product! } type Product { at: [Time!]! }'],
  ['Filter', 'input Filter { id: ID } type Query { product(filter: Filter): ID }'],
])(
  'rejects unsupported %s consistently before emitting schema-first artifacts',
  async (name, schemaSdl) => {
    const resolvers = [SchemaFirstStorefrontResolver];
    await expect(
      generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, { schemaSdl, tsconfig }),
    ).rejects.toThrow(name);
    expect(() => renderSchemaFirstCodegen(schemaSdl)).toThrow(name);
    await expect(
      renderSchemaFirstResolverChecks({
        schemaSdl,
        resolvers,
        tsconfig,
        out: 'checks.ts',
        gqlTypesImport: './helper',
      }),
    ).rejects.toThrow(name);
  },
);

it('resolves tagged interface values in existing runtime manifests', async () => {
  const runtime = {
    schemaSdl:
      'interface Node { id: ID! } type Product implements Node { id: ID! } type Query { product: Node! }',
    bindings: {
      Query: { product: { resolver: 'SchemaFirstStorefrontResolver', method: 'product' } },
    },
  };
  const result = await executeGraphqlRequest({
    runtime,
    resolvers: [SchemaFirstStorefrontResolver],
    resolveResolver: () => ({ product: () => ({ __typename: 'Product', id: 'p1' }) }),
    request: { query: '{product{__typename id}}' },
  });
  expect(result).toEqual({ data: { product: { __typename: 'Product', id: 'p1' } } });
});

@Resolver()
class DeferredProducts {
  @Query()
  product(): PromiseLike<Product> {
    const result = Promise.resolve({ id: 'p1', name: 'Desk' });
    return {
      // biome-ignore lint/suspicious/noThenProperty: This database query implements PromiseLike via a getter.
      get then() {
        return result.then.bind(result);
      },
    };
  }
}
it.each([true, false])('resolves schema-first PromiseLike results (legacy=%s)', async (legacy) => {
  const resolvers = [DeferredProducts];
  const generated = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    schemaSdl: 'type Query { product: Product! } type Product { id: ID! }',
    tsconfig,
  });
  const runtime = legacy
    ? {
        schemaSdl: generated.schemaSdl,
        bindings: { Query: { product: { resolver: 'DeferredProducts', method: 'product' } } },
      }
    : generated;
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => new DeferredProducts(),
      request: { query: '{product{id}}' },
    }),
  ).toEqual({ data: { product: { id: 'p1' } } });
});

it.each([
  ['Query', 'type Query { product: String } extend type Query { again: [[Query!]!]! }'],
  [
    'Mutation',
    'type Query { product: Product } type Product { actions: Mutation } type Mutation { save: String }',
  ],
])('keeps %s exclusive to the operation root', async (name, schemaSdl) => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const error = `cannot return root type ${name}`;
  expect(() => renderSchemaFirstCodegen(schemaSdl)).toThrow(error);
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, { schemaSdl, tsconfig }),
  ).rejects.toThrow(error);
  await expect(
    renderSchemaFirstResolverChecks({
      schemaSdl,
      resolvers,
      tsconfig,
      out: 'checks.ts',
      gqlTypesImport: './helper',
    }),
  ).rejects.toThrow(error);
});

it.each([
  ['Mutation', ''],
  ['Actions', 'union Actions = Mutation'],
  ['Writable', 'interface Writable { save: String }'],
])('prevents query traversal into a mutation through %s', async (type, definition) => {
  let writes = 0;
  const runtime = {
    schemaSdl: `type Query { product: ${type} } type Mutation ${type === 'Writable' ? 'implements Writable' : ''} { save: String } ${definition}`,
    bindings: {
      Query: { product: { resolver: 'SchemaFirstStorefrontResolver', method: 'product' } },
      Mutation: { save: { resolver: 'SchemaFirstStorefrontResolver', method: 'save' } },
    },
  };
  await expect(
    executeGraphqlRequest({
      runtime,
      resolvers: [SchemaFirstStorefrontResolver],
      resolveResolver: () => ({
        product: () => ({ __typename: 'Mutation' }),
        save: () => String(++writes),
      }),
      request: { query: '{product{... on Mutation{save}}}' },
    }),
  ).rejects.toThrow('cannot return root type Mutation');
  expect(writes).toBe(0);
});

@Resolver()
class Prices {
  @Query() product(
    input = readGraphqlArgs<{ id: string }>(),
  ): PromiseLike<{ id: string; price: (args: { currency: string }) => number }> {
    const value = {
      id: input.id,
      price: ({ currency }: { currency: string }) => (currency === 'USD' ? 1 : 2),
    };
    // biome-ignore lint/suspicious/noThenProperty: A deferred result starts work only when awaited.
    return { then: (resolve, reject) => Promise.resolve(value).then(resolve, reject) };
  }
}
it('isolates deferred root arguments and passes aliases to nested field methods', async () => {
  const resolvers = [Prices];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query {product(id: ID!): Product!} type Product{id: ID! price(currency:String!):Float!}',
  });
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => new Prices(),
    request: {
      query:
        '{a:product(id:"a"){id usd:price(currency:"USD") eur:price(currency:"EUR")} b:product(id:"b"){id}}',
    },
  });
  expect(result).toEqual({ data: { a: { id: 'a', usd: 1, eur: 2 }, b: { id: 'b' } } });
});

type LazyProduct<T> = PromiseLike<T> & { readonly cached?: boolean };
@Resolver()
class MixedProducts {
  @Query() product(): Product | LazyProduct<Product> {
    return new DeferredProducts().product();
  }
}
it('diagnoses ambiguous PromiseLike results during generation', async () => {
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([MixedProducts], {
      schemaSdl: 'type Query {product:Product!} type Product{id:ID!}',
      tsconfig,
    }),
  ).rejects.toThrow('PromiseLike');
});

it('awaits a native promise from another realm before reading a nested object', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query {product: Product!} type Product {detail(locale:String!):Detail!} type Detail {name:String!}',
  });
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => ({
      product: () => ({ detail: (): unknown => runInNewContext("Promise.resolve({name:'Desk'})") }),
    }),
    request: { query: '{product{detail(locale:"en"){name}}}' },
  });
  expect(result).toEqual({ data: { product: { detail: { name: 'Desk' } } } });
});

const storefront = () => {
  @Resolver()
  class Products {
    @Query() product() {
      return 'value';
    }
  }
  return Products;
};
it('rejects distinct resolver classes with the same binding name', async () => {
  const resolvers = [storefront(), storefront()];
  const schemaSdl = 'type Query {product:String!}';
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, { schemaSdl, tsconfig }),
  ).rejects.toThrow('Duplicate GraphQL resolver class name');
  await expect(
    executeGraphqlRequest({
      runtime: {
        schemaSdl,
        bindings: { Query: { product: { resolver: 'Products', method: 'product' } } },
      },
      resolvers,
      resolveResolver: (r) => new r(),
      request: { query: '{product}' },
    }),
  ).rejects.toThrow('Duplicate GraphQL resolver class name');
});

it.each([true, false])(
  'awaits lazy schema-first field methods (normalize getter=%s)',
  async (normalizeGetter) => {
    const resolvers = [SchemaFirstStorefrontResolver];
    const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
      tsconfig,
      schemaSdl:
        'type Query {product:Product!} type Product {detail(locale:String!): Detail!} type Detail {name:String! then:String!}',
    });
    const detail = ({ locale }: { locale: string }): Promise<{ name: string; then: string }> => {
      // biome-ignore lint/suspicious/noThenProperty: The SDL declares a string field named then.
      const result = Promise.resolve({ name: locale, ['then']: 'later' });
      const query = {
        [Symbol.toStringTag]: 'Promise',
        // biome-ignore lint/suspicious/noThenProperty: Exercise a structural Promise that is not a native instance.
        then: result.then.bind(result),
        catch: result.catch.bind(result),
        finally: result.finally.bind(result),
      };
      if (normalizeGetter)
        Object.defineProperty(query, 'then', { get: () => result.then.bind(result) });
      return Promise.resolve(query);
    };
    let reads = 0;
    const result = await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => ({
        product: () => ({
          get detail() {
            reads++;
            return detail;
          },
        }),
      }),
      request: { query: '{product{detail(locale:"en"){name}}}' },
    });
    expect(result).toEqual({ data: { product: { detail: { name: 'en' } } } });
    expect(reads).toBe(1);
  },
);

it('reads a nested then method only when selected and supplies its GraphQL arguments', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query { product:Product! } type Product { detail:Detail! } type Detail { name:String! then(locale:String!):String! }',
  });
  const locales: string[] = [];
  const detail = {
    [Symbol.toStringTag]: 'Detail',
    catch: 'data',
    finally: 'data',
    name: 'Desk',
    // biome-ignore lint/suspicious/noThenProperty: This SDL field is application data.
    then({ locale }: { locale: string }) {
      if (!locale) throw new Error('not a promise');
      locales.push(locale);
      return locale;
    },
  };
  const execute = (query: string) =>
    executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => ({ product: () => ({ detail }) }),
      request: { query },
    });
  expect(await execute('{product{detail{name}}}')).toEqual({
    data: { product: { detail: { name: 'Desk' } } },
  });
  expect(locales).toEqual([]);
  expect(await execute('{product{detail{localized:then(locale:"ja")}}}')).toEqual({
    data: { product: { detail: { localized: 'ja' } } },
  });
  expect(locales).toEqual(['ja']);
});

it('leaves an extra then getter unread outside the schema', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query{product:Product!} type Product{detail:Detail!} type Detail{name:String!}',
  });
  class Detail {
    readonly name = 'Desk';
    // biome-ignore lint/suspicious/noThenProperty: This extra getter is not part of the SDL.
    get then(): string {
      throw new Error('not selected');
    }
  }
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => ({ product: () => ({ detail: new Detail() }) }),
    request: { query: '{product{detail{name}}}' },
  });
  expect(result).toEqual({ data: { product: { detail: { name: 'Desk' } } } });
});

it('never treats a nested data property as a method result', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query{product:Product!} type Product{detail:Detail!} type Detail{name:String!}',
  });
  const detail = {
    name: 'Desk',
    catch: 'data',
    // biome-ignore lint/suspicious/noThenProperty: An unselected application method must not run.
    then() {
      throw new Error('unexpected call');
    },
  };
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => ({ product: () => ({ detail }) }),
    request: { query: '{product{detail{name}}}' },
  });
  expect(result).toEqual({ data: { product: { detail: { name: 'Desk' } } } });
});

it('uses explicitly implemented methods without exposing Object.prototype', async () => {
  class Localized {
    toString(args?: { locale: string }) {
      return args?.locale ?? 'default';
    }
  }
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl: 'type Query{product:[Product!]!} type Product{toString(locale:String!):String}',
  });
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => ({
      product: () => [
        new Localized(),
        {},
        runInNewContext('({})'),
        runInNewContext('new (class {toString(){return "foreign"}})()'),
      ],
    }),
    request: { query: '{product{text:toString(locale:"en")}}' },
  });
  expect(result).toEqual({
    data: { product: [{ text: 'en' }, { text: null }, { text: null }, { text: 'foreign' }] },
  });
});

it('does not assimilate unselected methods on nested method results', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    tsconfig,
    schemaSdl:
      'type Query{product:Product!} type Product {detail:Detail!} type Detail {name:String! then:String! catch:String! finally:String!}',
  });
  const detail = () => ({
    name: 'desk',
    // biome-ignore lint/suspicious/noThenProperty: GraphQL fields can have all three Promise method names.
    then() {
      throw new Error('not selected');
    },
    catch() {
      return 'c';
    },
    finally() {
      return 'f';
    },
  });
  const result = await executeGraphqlRequest({
    runtime,
    resolvers,
    resolveResolver: () => ({ product: () => ({ detail }) }),
    request: { query: '{product{detail{name}}}' },
  });
  expect(result).toEqual({ data: { product: { detail: { name: 'desk' } } } });
});

it('requires regeneration for legacy bindings with an ambiguous then field', async () => {
  const runtime = {
    schemaSdl: 'type Query {product:Product!} type Product {id:ID! then:String!}',
    bindings: { Query: { product: { resolver: 'DeferredProducts', method: 'product' } } },
  };
  await expect(
    executeGraphqlRequest({
      runtime,
      resolvers: [DeferredProducts],
      resolveResolver: () => new DeferredProducts(),
      request: { query: '{product{id}}' },
    }),
  ).rejects.toThrow(/Query.product.*rebuild/);
});

@Resolver()
class OverloadedPing {
  ping(): string;
  @Query()
  ping(): string {
    return 'ok';
  }
}

it('executes an overloaded operation with one consistent return type', async () => {
  const resolvers = [OverloadedPing];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    schemaSdl: 'type Query { ping: String! }',
    tsconfig,
  });
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => new OverloadedPing(),
      request: { query: '{ping}' },
    }),
  ).toEqual({ data: { ping: 'ok' } });
});

it('preserves the iteration order of output arrays', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    schemaSdl: 'type Query { product: [Product!]! } type Product { id: ID! }',
    tsconfig,
  });
  const rows = [{ id: 'a' }, { id: 'b' }];
  rows[Symbol.iterator] = () => rows.slice().reverse().values();
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => ({ product: () => rows }),
      request: { query: '{product{id}}' },
    }),
  ).toEqual({ data: { product: [{ id: 'b' }, { id: 'a' }] } });
});

@Resolver()
class AmbiguousPing {
  ping(): string;
  ping(input: { id: string }): Promise<string>;
  @Query()
  ping(input?: { id: string }): string | Promise<string> {
    return input ? Promise.resolve(input.id) : 'ok';
  }
}

it('rejects overloads with conflicting result modes', async () => {
  await expect(
    generateSchemaFirstGraphqlRuntimeForResolvers([AmbiguousPing], {
      schemaSdl: 'type Query { ping: String! }',
      tsconfig,
    }),
  ).rejects.toThrow(/ambiguous return types.*ping/);
});

@Resolver()
class OverloadedObjectProduct {
  product(id: string): { id: string };
  product(): { id: string };
  @Query()
  product(id = 'p1'): { id: string } {
    return { id };
  }
}

it('accepts overloads returning structurally identical anonymous object types', async () => {
  const resolvers = [OverloadedObjectProduct];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    schemaSdl: 'type Query { product: Product! } type Product { id: ID! }',
    tsconfig,
  });
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => new OverloadedObjectProduct(),
      request: { query: '{product{id}}' },
    }),
  ).toEqual({ data: { product: { id: 'p1' } } });
});

it('reads regular fields from a proxy that implements only a get trap', async () => {
  const resolvers = [SchemaFirstStorefrontResolver];
  const runtime = await generateSchemaFirstGraphqlRuntimeForResolvers(resolvers, {
    schemaSdl: 'type Query { product: Product! } type Product { id: ID! }',
    tsconfig,
  });
  const proxy = new Proxy(
    {},
    {
      get: (_target, prop) => (prop === 'id' ? 'p1' : undefined),
    },
  );
  expect(
    await executeGraphqlRequest({
      runtime,
      resolvers,
      resolveResolver: () => ({ product: () => proxy }),
      request: { query: '{product{id}}' },
    }),
  ).toEqual({ data: { product: { id: 'p1' } } });
});
