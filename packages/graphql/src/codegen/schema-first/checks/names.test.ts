import { resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { Query, Resolver } from '../../../index';
import { tsconfig } from '../../../test/fixtures/tsconfig';
import { renderSchemaFirstCodegen } from '../types/codegen';
import { renderSchemaFirstResolverChecks } from './codegen';

@Resolver()
export class Gql {
  @Query() priceList() {
    return null;
  }
  @Query() matrix() {
    return [['ok']];
  }
  @Query() readGraphqlArgs() {
    return null;
  }
  @Query() validateGraphqlArgs() {
    return null;
  }
  @Query('Gql') ['load\nitem']() {
    return { id: '1' };
  }
}

const schemaSdl = `type Query { priceList: Prices matrix: [[String!]!]! Gql: Record! readGraphqlArgs: StandardSchemaV1 validateGraphqlArgs: Gql }
type Record {id:ID!}
type Promise {id:ID!}
type Prices { price(currency:String!):Float! }
type StandardSchemaV1 {next:Record}
type Gql {item:Record}`;

it('type-checks the generated helper, resolver checks and consumer together', async () => {
  const out = resolve(__dirname, 'checks.ts');
  const checks = await renderSchemaFirstResolverChecks({
    schemaSdl,
    resolvers: [Gql],
    tsconfig,
    out,
    gqlTypesImport: './helper',
  });
  const files = new Map([
    [out, checks],
    [resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schemaSdl)],
    [
      resolve(__dirname, 'names.test.ts'),
      "export class Gql { priceList(){return null} matrix(){return [['ok']]} readGraphqlArgs(){return null} validateGraphqlArgs(){return null} ['load\\nitem'](){return {id:'1'};} }",
    ],
    [
      resolve(__dirname, 'consumer.ts'),
      `import { Gql } from './helper';
 const record: Gql.Query.Gql.Result = {id:'1'};
 const computed: Gql.Query.Gql.Result = {id: () => '1'};
 const deferred: Gql.Query.Gql.AsyncResult = Promise.resolve(record);
 const raw: Gql.Record = {id:'1'};
 raw.id.toUpperCase();
 export const serviceResult: Gql.Query.Gql.Result = raw;
 const prices: Gql.Prices = {price: ({currency})=> currency==="USD"?1:2};
 const matrix: Gql.Query.matrix.Result = [["value"]];
 // @ts-expect-error Nested arrays must be read-only.
 matrix[0].push("extra");
 const args: Gql.Query.Gql.Args = Gql.Query.Gql.args();
 // @ts-expect-error ID is required.
 const invalid: Gql.Record = {};
 export {record,args,invalid,prices,computed,matrix,deferred};`,
    ],
  ]);
  expect(diagnostics(files)).toEqual([]);
});
const diagnostics = (files: ReadonlyMap<string, string>) => {
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
    noUnusedLocals: true,
    noUnusedParameters: true,
    skipLibCheck: true,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
  };
  const host = ts.createCompilerHost(options);
  const { fileExists, readFile } = host;
  host.fileExists = (name) => files.has(name) || fileExists(name);
  host.readFile = (name) => files.get(name) ?? readFile(name);
  const program = ts.createProgram([...files.keys()], options, host);
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
};

@Resolver()
class Details {
  @Query() detail() {
    return { name: 'desk' };
  }
}

it('checks every result branch even when a data method is called then', async () => {
  const schemaSdl =
    'type Query{detail:Detail!} type Detail{name:String! then(locale:String!):String!}';
  const out = resolve(__dirname, 'checks.ts');
  const checks = await renderSchemaFirstResolverChecks({
    schemaSdl,
    resolvers: [Details],
    tsconfig,
    out,
    gqlTypesImport: './helper',
  });
  const files = new Map([
    [out, checks],
    [resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schemaSdl)],
    [
      resolve(__dirname, 'names.test.ts'),
      'export declare class Details {detail():{name:string;then:string}|{then(args:{locale:string}):string}}',
    ],
  ]);
  expect(diagnostics(files)).toEqual([
    expect.stringContaining("does not satisfy the constraint 'true'"),
  ]);
});

it('checks zero argument methods against the nested output shape', async () => {
  const schemaSdl = 'type Query{detail:Detail!} type Detail{profile:Profile!} type Profile{id:ID!}';
  const out = resolve(__dirname, 'checks.ts');
  const checks = await renderSchemaFirstResolverChecks({
    schemaSdl,
    resolvers: [Details],
    tsconfig,
    out,
    gqlTypesImport: './helper',
  });
  const files = new Map([
    [out, checks],
    [resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schemaSdl)],
    [
      resolve(__dirname, 'names.test.ts'),
      'export declare class Details {detail():{profile():{id:string}}}',
    ],
  ]);
  expect(diagnostics(files)).toEqual([]);
});

it.each([
  [
    '{store:Store!} type Store{item(id:ID!):Item!} type Item{name:String!}',
    '{store:{item(input:{id:string}):{name():string}}}',
    true,
  ],
  [
    '{seller(id: ID!): Seller!} type Seller { id: ID! }',
    '{seller(a:{id:string}):PromiseLike<{id:string}>}',
    false,
  ],
  [
    '{seller(id: ID!): Seller!} type Seller { id: ID! }',
    '{seller(a:{id:string}):Promise<{id:string}>}',
    true,
  ],
  ['{seller: Seller!} type Seller { id: ID! }', '{seller():PromiseLike<{id:string}>}', false],
  [
    '{seller: Seller!} type Seller { id: ID! }',
    'PromiseLike<{seller():Promise<{id:string}>}>',
    true,
  ],
  ['{seller: Seller!} type Seller { id: ID! }', '{seller:Promise<{id:string}>}', false],
  ['{item:Item!} type Item {name:String!}', '{item:{name:string;then():never}}', true],
  ['{then:String!}', 'Promise<{then():string}>', false],
  ['{then:String!}', 'PromiseLike<{then:string}>', true],
  ['{then:String!}', '{then():string}', true],
  ['{toString:String!}', '{}', false],
  ['{toString:String!}', 'Promise<any>', true],
  ['{toString:String!}', 'Promise<{}>', false],
  ['{then:String! toString:String!}', '{then():never}', false],
  ['{then:String! toString:String!}', '{then():never;toString():string}', true],
  ['{toString:String!}', '{toString():string}', true],
  ['{nested:Child!} type Child {toString:String!}', '{nested:{}}', false],
  [
    '{nested:[Child!]!} type Child {toString:String!}',
    'Promise<{nested():Promise<readonly {}[]>}>',
    false,
  ],
  [
    '{nested:[Child!]!} type Child {toString:String!}',
    'Promise<{nested():Promise<readonly {toString():string}[]>}>',
    true,
  ],
  ['{next:Detail toString:String!}', "import('./helper').Gql.Query.detail.Result", true],
  [
    '{children:[Detail!]! toString:String!}',
    '{children:{children:never[]}[];toString():string}',
    false,
  ],
  ['{next:Detail toString:String!}', '{next:null;toString:string}', true],
  ['{next:Detail toString:String!}', '{next:{next:null}|null;toString():string}', false],
  [
    '{next:Detail toString:String!}',
    '{next:{next:{next:null};toString():string};toString():string}',
    false,
  ],
  ['{item: Item!} type Item {name:String!}', '{item: {name:string; extra: string}}', true],
] as const)(
  'checks resolver sources at every field depth for %s with %s',
  async (fields, source, valid) => {
    const schemaSdl = `type Query{detail:Detail!} type Detail${fields}`;
    const out = resolve(__dirname, 'checks.ts');
    const checks = await renderSchemaFirstResolverChecks({
      schemaSdl,
      resolvers: [Details],
      tsconfig,
      out,
      gqlTypesImport: './helper',
    });
    const files = new Map([
      [out, checks],
      [resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schemaSdl)],
      [resolve(__dirname, 'names.test.ts'), `export declare class Details {detail():${source}}`],
    ]);
    expect(diagnostics(files)).toEqual(
      valid ? [] : [expect.stringContaining("does not satisfy the constraint 'true'")],
    );
  },
);

it.each(['then', 'then(locale:String!)'])(
  'allows callable %s fields on synchronous data only',
  (signature) => {
    const sdl = `type Query {product:Product!} type Product {detail:Detail!} type Detail {${signature}:String!}`;
    const files = new Map([
      [resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(sdl)],
      [
        resolve(__dirname, 'use.ts'),
        `import type {Gql} from './helper';
 type Product=Gql.Query.product.Result;
 const sync:Product={detail:()=>({then(){return 'later'}})};
 const asyncData:Product={detail:async()=>({then:'later'})};
 declare const pending:Promise<{then():string}>;
 // @ts-expect-error A callable then is invoked by Promise resolution.
 const invalid:Product={detail:()=>pending};
 export {sync,asyncData,invalid};`,
      ],
    ]);
    expect(diagnostics(files)).toEqual([]);
  },
);

it('emits only referenced helpers for a root result with a then field', () => {
  const schema = 'type Query { product: Product! } type Product { then: String! }';
  expect(
    diagnostics(new Map([[resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schema)]])),
  ).toEqual([]);
});

it('keeps built-in async types visible to fields named globalThis', () => {
  const schemaSdl = 'type Query { globalThis: String! book: Book! } type Book { id: ID! }';
  expect(
    diagnostics(new Map([[resolve(__dirname, 'helper.ts'), renderSchemaFirstCodegen(schemaSdl)]])),
  ).toEqual([]);
});
