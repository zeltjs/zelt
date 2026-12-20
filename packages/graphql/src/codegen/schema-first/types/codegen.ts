import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { GraphQLArgument, GraphQLField, GraphQLObjectType, GraphQLType } from 'graphql';
import {
  isIntrospectionType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
} from 'graphql';
import { declaresThenField } from '../../../runtime/invocation/main';
import { computeSchemaSdlHash, upsertGraphqlCodegenManifestEntry } from '../manifest/main';
import { readHelperSchema } from './main';

const BUILTIN_SCALARS = new Map<string, string>([
  ['ID', 'string'],
  ['String', 'string'],
  ['Int', 'number'],
  ['Float', 'number'],
  ['Boolean', 'boolean'],
]);

export type SchemaFirstCodegenOptions = {
  readonly schema: string;
  readonly out: string;
  readonly cwd: string;
};

export type SchemaFirstCodegenResult = {
  readonly changed: boolean;
};

type TypeRenderOptions = {
  readonly methods?: 'boolean' | '_$Methods';
  readonly nullable: boolean;
};

const writeIfChanged = async (path: string, content: string): Promise<boolean> => {
  if (existsSync(path)) {
    const existing = await readFile(path, 'utf8');
    if (existing === content) return false;
  }
  await writeFile(path, content, 'utf8');
  return true;
};

/** @throws {Error} */
const renderNamedType = (type: GraphQLType, methods: TypeRenderOptions['methods']): string => {
  if (isObjectType(type)) return `$Gql.${type.name}<${methods ?? 'false'}>`;
  if (isScalarType(type)) {
    const scalar = BUILTIN_SCALARS.get(type.name);
    if (scalar) return scalar;
    throw new Error(`Schema-first codegen does not support custom scalar "${type.name}" yet.`);
  }
  throw new Error(`Schema-first codegen does not support GraphQL type "${String(type)}" yet.`);
};

/** @throws {Error} */
const renderType = (type: GraphQLType, options: TypeRenderOptions): string => {
  if (isNonNullType(type)) {
    return renderType(type.ofType, { ...options, nullable: false });
  }

  const nullable = options.nullable;
  const rendered = isListType(type)
    ? `readonly (${renderType(type.ofType, { ...options, nullable: true })})[]`
    : renderNamedType(type, options.methods);

  return nullable ? `${rendered} | null` : rendered;
};

/** @throws {Error} */
const renderInputField = (field: GraphQLArgument): string => {
  const isOptional = !isNonNullType(field.type);
  const optional = isOptional ? '?' : '';
  return `    readonly ${field.name}${optional}: ${renderType(field.type, {
    nullable: true,
  })};`;
};

/** @throws {Error} */
const renderArgsType = (field: GraphQLField<unknown, unknown>): string => {
  const args = field.args;
  if (args.length === 0) return '{ readonly [key: string]: never }';
  return ['{', ...args.map((arg) => renderInputField(arg)), '  }'].join('\n');
};

const resolvedType = (type: GraphQLField<unknown, unknown>['type'], result: string): string =>
  declaresThenField(type) ? `$Resolved<${result}>` : result;

/** @throws {Error} */
const renderObjectField = (field: GraphQLField<unknown, unknown>): string => {
  const result = renderType(field.type, { nullable: true, methods: '_$Methods' });
  const resolved = resolvedType(field.type, result);
  const asyncResult = ` | globalThis.Promise<${resolved}>`;
  const method = field.args.length
    ? ` | ((args: ${renderArgsType(field)}) => ${result}${asyncResult})`
    : ` | (_$Methods extends true ? (args: ${renderArgsType(field)}) => ${result}${asyncResult} : never)`;
  return `    readonly ${field.name}: ${result}${method};`;
};

/** @throws {Error} */
const renderObjectType = (type: GraphQLObjectType): string => {
  const fields = Object.values(type.getFields());
  return [
    `  export type ${type.name}<_$Methods extends boolean = false> = {`,
    ...fields.map((field) => renderObjectField(field)),
    '  };',
  ].join('\n');
};

/** @throws {Error} */
const renderOperationField = (field: GraphQLField<unknown, unknown>): string =>
  [
    `    export namespace ${field.name} {`,
    `      export type Args = ${renderArgsType(field)};`,
    `      export type Result = ${renderType(field.type, { nullable: true, methods: 'boolean' })};`,
    `      export type AsyncResult = $Async<${resolvedType(field.type, 'Result')}>;`,
    '      export function args(): Args;',
    '      export function args<Schema extends $StandardSchemaV1<unknown, Args>>(',
    '        schema: Schema,',
    '      ): $StandardSchemaV1.InferOutput<Schema>;',
    '      export function args(schema?: $StandardSchemaV1): Args {',
    '        return schema ? ($validateGraphqlArgs(schema) as Args) : $readGraphqlArgs<Args>();',
    '      }',
    '    }',
  ].join('\n');

/** @throws {Error} */
const renderOperationNamespace = (
  name: 'Query' | 'Mutation',
  type: GraphQLObjectType | undefined | null,
): string | undefined => {
  if (!type) return undefined;
  return [
    `  export namespace ${name} {`,
    ...Object.values(type.getFields()).map((field) => renderOperationField(field)),
    '  }',
  ].join('\n');
};

/** @throws {Error} */
export const renderSchemaFirstCodegen = (schemaSdl: string): string => {
  const schema = readHelperSchema(schemaSdl);
  const query = schema.getQueryType();
  const mutation = schema.getMutationType();
  const objectTypes = Object.values(schema.getTypeMap())
    .filter(isObjectType)
    .filter((type) => !isIntrospectionType(type) && type !== query && type !== mutation);
  const parts = [
    "import type { StandardSchemaV1 as $StandardSchemaV1 } from '@zeltjs/graphql';",
    "import { readGraphqlArgs as $readGraphqlArgs, validateGraphqlArgs as $validateGraphqlArgs } from '@zeltjs/graphql';",
    '',
    `export const schema = { sdl: ${JSON.stringify(schemaSdl)} } as const;`,
    '',
    // GraphQL names cannot contain $, so user fields cannot shadow internal references.
    'type $Async<T> = PromiseLike<T>;',
    [query, mutation, ...objectTypes]
      .filter(isObjectType)
      .some((type) =>
        Object.values(type.getFields()).some((field) => declaresThenField(field.type)),
      )
      ? 'type $Resolved<T> = T extends { readonly then: infer F } ? T & { readonly then: Exclude<F, (...args: never[]) => unknown> } : T;'
      : undefined,
    'namespace $Gql {',
    renderOperationNamespace('Query', query),
    renderOperationNamespace('Mutation', mutation),
    ...objectTypes.map((type) => renderObjectType(type)),
    '}',
    'export { $Gql as Gql };',
    '',
  ].flatMap((part) => (part === undefined ? [] : [part]));

  return parts.join('\n');
};

/** @throws {Error} */
export const generateSchemaFirstCodegen = async (
  options: SchemaFirstCodegenOptions,
): Promise<SchemaFirstCodegenResult> => {
  const schemaPath = resolve(options.schema);
  const outPath = resolve(options.out);
  const schemaSdl = await readFile(schemaPath, 'utf8');
  const generated = renderSchemaFirstCodegen(schemaSdl);
  await mkdir(dirname(outPath), { recursive: true });
  const changed = await writeIfChanged(outPath, generated);
  await upsertGraphqlCodegenManifestEntry(options.cwd, {
    sdlHash: await computeSchemaSdlHash(schemaSdl),
    schemaPath,
    helperPath: outPath,
  });
  return { changed };
};
