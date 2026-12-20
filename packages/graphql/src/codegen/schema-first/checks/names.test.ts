import { resolve } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { Query, Resolver } from '../../../index';
import { tsconfig } from '../../../test/fixtures/tsconfig';
import { renderSchemaFirstCodegen } from '../types/codegen';
import { renderSchemaFirstResolverChecks } from './codegen';

@Resolver()
export class Gql {
  @Query('Gql') item() {
    return { id: '1' };
  }
}

const schemaSdl = `type Query { Gql: Record! readGraphqlArgs: StandardSchemaV1 validateGraphqlArgs: Gql }
type Record {id:ID!}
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
    [resolve(__dirname, 'names.test.ts'), "export class Gql { item(){return {id:'1'};} }"],
    [
      resolve(__dirname, 'consumer.ts'),
      `import { Gql } from './helper';
 const record: Gql.Query.Gql.Result = {id:'1'};
 const args: Gql.Query.Gql.Args = Gql.Query.Gql.args();
 // @ts-expect-error ID is required.
 const invalid: Gql.Record = {};
 export {record,args,invalid};`,
    ],
  ]);
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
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
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
  ).toEqual([]);
});
