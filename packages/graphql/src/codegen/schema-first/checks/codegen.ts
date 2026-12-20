import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { GENERATED_FILE_HEADER_MARKER } from '@zeltjs/cli';
import type { ClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import { getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { GraphQLSchema } from 'graphql';
import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import type { RootOperation } from '../operation/main';
import { readRootOperation } from '../operation/main';
import { readHelperSchema } from '../types/main';

export type GenerateSchemaFirstResolverChecksOptions = {
  readonly schemaSdl: string;
  readonly resolvers: readonly GraphqlResolverClass[];
  readonly tsconfig?: string;
  readonly out: string;
  readonly gqlTypesImport: string;
};

export type GenerateSchemaFirstResolverChecksResult = {
  readonly changed: boolean;
};

type RootOperationKind = 'Query' | 'Mutation';

type ResolverCheck = {
  readonly resolverName: string;
  readonly sourceFile: string;
  readonly methodName: string;
  readonly rootTypeName: RootOperationKind;
  readonly fieldName: string;
  readonly hasArgs: boolean;
};

/** @throws {Error} */
const requireIdentifier = (name: string, usage: string): void => {
  if (/^[$A-Z_a-z][$\w]*$/.test(name)) return;
  throw new Error(`Schema-first resolver checks require ${usage} to be a TypeScript identifier.`);
};

const quoteTsString = (value: string): string =>
  `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

// Exported so callers that generate the `out` path themselves (e.g. the
// resolverChecks auto-wiring in graphql-plugin.lib.ts) can derive the same
// relative import specifier without duplicating this logic.
export const toResolverChecksImportSpecifier = (fromFile: string, toFile: string): string => {
  const raw = relative(dirname(resolve(fromFile)), resolve(toFile))
    .replaceAll('\\', '/')
    .replace(/\.[cm]?[tj]sx?$/, '');
  return raw.startsWith('.') ? raw : `./${raw}`;
};

/** @throws {Error} */
const getResolverSourceFile = (metadata: ClassMetadata, resolverName: string): string => {
  const sourceFile = metadata.pos?.sourceFile;
  if (!sourceFile) {
    throw new Error(`Schema-first resolver checks could not locate ${resolverName}.`);
  }
  return sourceFile;
};

/** @throws {Error} */
const addRootCheck = (
  checks: ResolverCheck[],
  schema: GraphQLSchema,
  resolverName: string,
  sourceFile: string,
  methodName: string,
  operation: RootOperation,
): void => {
  const rootTypeName = operation.kind === 'query' ? 'Query' : 'Mutation';
  const { fieldName } = operation;
  const root = operation.kind === 'query' ? schema.getQueryType() : schema.getMutationType();
  const field = root?.getFields()[fieldName];
  if (!field)
    throw new Error(`Schema-first resolver checks could not find ${rootTypeName}.${fieldName}.`);
  checks.push({
    resolverName,
    sourceFile,
    methodName,
    rootTypeName,
    fieldName,
    hasArgs: field.args.length > 0,
  });
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const collectResolverChecks = async (
  options: GenerateSchemaFirstResolverChecksOptions,
): Promise<readonly ResolverCheck[]> => {
  const schema = readHelperSchema(options.schemaSdl);
  const checks: ResolverCheck[] = [];

  for (const resolver of new Set(options.resolvers)) {
    const metadataResult = await getTypeMetadata(resolver, {
      expandStrategy: 'always',
      ...(options.tsconfig !== undefined && { tsconfig: options.tsconfig }),
    });
    if (metadataResult.isErr()) {
      throw new Error(
        `Failed to inspect GraphQL resolver ${resolver.name}: ${metadataResult.error.message}`,
      );
    }

    const metadata = metadataResult.value;
    const sourceFile = getResolverSourceFile(metadata, resolver.name);
    requireIdentifier(resolver.name, resolver.name);

    for (const method of metadata.methods) {
      if (typeof method.name !== 'string') continue;
      const operation = readRootOperation(method);
      if (!operation) continue;
      addRootCheck(checks, schema, resolver.name, sourceFile, method.name, operation);
    }
  }

  return checks;
};

const renderPreamble = (): readonly string[] => [
  'type Params<Fn> = Fn extends (...args: infer Params) => unknown ? Params : never;',
  'type FirstArg<Fn> = Fn extends (...args: infer Params) => unknown',
  '  ? Params extends readonly []',
  '    ? never',
  '    : Params[0]',
  '  : never;',
  'type AssertTrue<T extends true> = T;',
  'type IsAssignable<Actual, Expected> = [Actual] extends [Expected] ? true : false;',
  'type IsMutuallyAssignable<Actual, Expected> = IsAssignable<Actual, Expected> extends true',
  '  ? IsAssignable<Expected, Actual>',
  '  : false;',
  'type IsOptionalArg<Arg> = undefined extends Arg ? true : false;',
  'type HasNoParams<Fn> = Params<Fn> extends readonly unknown[]',
  "  ? Params<Fn>['length'] extends 0",
  '    ? true',
  '    : false',
  '  : false;',
  'type HasCompatibleTailParams<Fn> = Params<Fn> extends readonly []',
  '  ? true',
  '  : Fn extends (arg: FirstArg<Fn>) => unknown',
  '    ? true',
  '    : false;',
  'type AllowsNoArgsField<Fn, Args> = HasNoParams<Fn> extends true',
  '  ? HasCompatibleTailParams<Fn>',
  '  : IsMutuallyAssignable<Exclude<FirstArg<Fn>, undefined>, Args> extends true',
  '    ? IsOptionalArg<FirstArg<Fn>> extends true',
  '      ? HasCompatibleTailParams<Fn>',
  '      : false',
  '    : false;',
];

const renderCheck = (check: ResolverCheck, index: number, out: string): readonly string[] => {
  const aliasBase = `_Check_${index}`;
  const source = quoteTsString(toResolverChecksImportSpecifier(out, check.sourceFile));
  const methodType = `import(${source}).${check.resolverName}[${quoteTsString(check.methodName)}]`;
  const fieldTypes = `Gql.${check.rootTypeName}.${check.fieldName}`;
  if (!check.hasArgs) {
    return [
      `type ${aliasBase}_args = AssertTrue<AllowsNoArgsField<${methodType}, ${fieldTypes}.Args>>;`,
      `type ${aliasBase}_return = AssertTrue<IsAssignable<Awaited<ReturnType<${methodType}>>, ${fieldTypes}.Result>>;`,
    ];
  }
  return [
    `type ${aliasBase}_args = AssertTrue<IsMutuallyAssignable<Exclude<FirstArg<${methodType}>, undefined>, ${fieldTypes}.Args>>;`,
    `type ${aliasBase}_args_optional = AssertTrue<IsOptionalArg<FirstArg<${methodType}>>>;`,
    `type ${aliasBase}_args_tail = AssertTrue<HasCompatibleTailParams<${methodType}>>;`,
    `type ${aliasBase}_return = AssertTrue<IsAssignable<Awaited<ReturnType<${methodType}>>, ${fieldTypes}.Result>>;`,
  ];
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const renderSchemaFirstResolverChecks = async (
  options: GenerateSchemaFirstResolverChecksOptions,
): Promise<string> => {
  const checks = await collectResolverChecks(options);
  const parts = [
    `// ${GENERATED_FILE_HEADER_MARKER}`,
    `import type { Gql } from ${quoteTsString(options.gqlTypesImport)};`,
    '',
    ...renderPreamble(),
    '',
    ...checks.flatMap((check, index) => [...renderCheck(check, index, options.out), '']),
  ];
  return parts.join('\n');
};

const writeIfChanged = async (path: string, content: string): Promise<boolean> => {
  if (existsSync(path)) {
    const existing = await readFile(path, 'utf8');
    if (existing === content) return false;
  }
  await writeFile(path, content, 'utf8');
  return true;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSchemaFirstResolverChecks = async (
  options: GenerateSchemaFirstResolverChecksOptions,
): Promise<GenerateSchemaFirstResolverChecksResult> => {
  const outPath = resolve(options.out);
  const generated = await renderSchemaFirstResolverChecks({ ...options, out: outPath });
  await mkdir(dirname(outPath), { recursive: true });
  return { changed: await writeIfChanged(outPath, generated) };
};
