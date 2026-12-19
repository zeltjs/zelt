import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { GraphQLArgument, GraphQLField, GraphQLObjectType, GraphQLType } from 'graphql';
import {
  GraphQLBoolean,
  GraphQLFloat,
  GraphQLID,
  GraphQLInt,
  GraphQLString,
  isIntrospectionType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
} from 'graphql';
import { computeSchemaSdlHash, upsertGraphqlCodegenManifestEntry } from '../manifest/main';
import { readSchemaFirstSchema } from '../operation/main';

const BUILTIN_SCALARS = new Map<GraphQLType, string>([
  [GraphQLID, 'string'],
  [GraphQLString, 'string'],
  [GraphQLInt, 'number'],
  [GraphQLFloat, 'number'],
  [GraphQLBoolean, 'boolean'],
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
const renderNamedType = (type: GraphQLType): string => {
  if (isObjectType(type)) return `$Gql.${type.name}`;
  if (isScalarType(type)) {
    const scalar = BUILTIN_SCALARS.get(type);
    if (scalar) return scalar;
    throw new Error(`Schema-first codegen does not support custom scalar "${type.name}" yet.`);
  }
  throw new Error(`Schema-first codegen does not support GraphQL type "${String(type)}" yet.`);
};

const parenthesizeArrayElement = (type: string): string =>
  type.includes(' | ') ? `(${type})` : type;

/** @throws {Error} */
const renderType = (type: GraphQLType, options: TypeRenderOptions): string => {
  if (isNonNullType(type)) {
    return renderType(type.ofType, { nullable: false });
  }

  const nullable = options.nullable;
  const rendered = isListType(type)
    ? `readonly ${parenthesizeArrayElement(renderType(type.ofType, { nullable: true }))}[]`
    : renderNamedType(type);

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
  if (args.length === 0) return '{ [key: string]: never }';
  return ['{', ...args.map((arg) => renderInputField(arg)), '  }'].join('\n');
};

/** @throws {Error} */
const renderObjectField = (field: GraphQLField<unknown, unknown>): string => {
  return `    readonly ${field.name}: ${renderType(field.type, {
    nullable: true,
  })};`;
};

/** @throws {Error} */
const renderObjectType = (type: GraphQLObjectType): string => {
  const fields = Object.values(type.getFields());
  return [
    `  export type ${type.name} = {`,
    ...fields.map((field) => renderObjectField(field)),
    '  };',
  ].join('\n');
};

/** @throws {Error} */
const renderOperationField = (field: GraphQLField<unknown, unknown>): string =>
  [
    `    export namespace ${field.name} {`,
    `      export type Args = ${renderArgsType(field)};`,
    `      export type Result = ${renderType(field.type, { nullable: true })};`,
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
  const schema = readSchemaFirstSchema(schemaSdl);
  const query = schema.getQueryType();
  const mutation = schema.getMutationType();
  const objectTypes = Object.values(schema.getTypeMap())
    .filter(isObjectType)
    .filter((type) => !isIntrospectionType(type) && type !== query && type !== mutation);
  const parts = [
    "import type { StandardSchemaV1 as $StandardSchemaV1 } from '@zeltjs/graphql';",
    "import { readGraphqlArgs as $readGraphqlArgs, validateGraphqlArgs as $validateGraphqlArgs } from '@zeltjs/graphql';",
    '',
    // GqlSchemaRef-compatible: graphql() endpoints pass this export as their
    // `schema` option to opt into the schema-first line.
    `export const schema = { sdl: ${JSON.stringify(schemaSdl)} } as const;`,
    '',
    // GraphQL identifiers cannot contain $, so fields cannot shadow these internal bindings.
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
  // Recorded on every run (not just when the helper changed) so the
  // manifest always reflects the current schema/helper pairing that
  // resolverChecks generation looks up later.
  await upsertGraphqlCodegenManifestEntry(options.cwd, {
    sdlHash: await computeSchemaSdlHash(schemaSdl),
    schemaPath,
    helperPath: outPath,
  });
  return { changed };
};
