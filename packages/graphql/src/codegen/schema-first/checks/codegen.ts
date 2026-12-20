import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { GENERATED_FILE_HEADER_MARKER } from '@zeltjs/cli';
import { isIntrospectionType, isObjectType } from 'graphql';
import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { isPrototypeKey } from '../../../runtime/names/main';
import { bindRootOperations } from '../operation/main';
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
  `'${JSON.stringify(value).slice(1, -1).replaceAll("'", "\\'")}'`;

// Exported so callers that generate the `out` path themselves (e.g. the
// resolverChecks auto-wiring in graphql-plugin.lib.ts) can derive the same
// relative import specifier without duplicating this logic.
export const toResolverChecksImportSpecifier = (fromFile: string, toFile: string): string => {
  const raw = relative(dirname(resolve(fromFile)), resolve(toFile))
    .replaceAll('\\', '/')
    .replace(/\.[cm]?[tj]sx?$/, '');
  return raw.startsWith('.') ? raw : `./${raw}`;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const collectResolverChecks = async (options: GenerateSchemaFirstResolverChecksOptions) => {
  const schema = readHelperSchema(options.schemaSdl);
  const { operations } = await bindRootOperations(schema, options.resolvers, options);
  const checkKeys = Object.values(schema.getTypeMap())
    .filter(isObjectType)
    .some(
      (type) => !isIntrospectionType(type) && Object.keys(type.getFields()).some(isPrototypeKey),
    );
  const checks = operations.map<ResolverCheck>(({ root, fieldName, invocation, sourceFile }) => {
    const { resolver, method } = invocation;
    requireIdentifier(resolver, resolver);
    const type = root === 'Query' ? schema.getQueryType() : schema.getMutationType();
    const field = type?.getFields()[fieldName];
    if (!field)
      throw new Error(`Schema-first resolver checks could not find ${root}.${fieldName}.`);
    return {
      resolverName: resolver,
      methodName: method,
      rootTypeName: root,
      fieldName,
      sourceFile,
      hasArgs: field.args.length > 0,
    };
  });
  return { checks, checkKeys };
};

// TypeScript accepts inherited Object methods even when the resolver declares no such field.
// Recursive children can be assignable to their parents while declaring different keys.
const explicitKeyChecks = [
  // A synchronous then() can infer unknown, which has no keys. A genuine Promise<any> permits every key.
  'type Supplied<T> = T extends (...args: never[]) => infer V ? Supplied<V>',
  '  : T extends PromiseLike<infer V> ? unknown extends V ? keyof V extends never ? T : V : Supplied<V> : T;',
  'type Visit<T, S> = (pair: [T, S, keyof T]) => [T, S, keyof T];',
  'type MissingKeys<T, S, Seen = never> = S extends (...args: never[]) => unknown ? never',
  '  : T extends object ? Visit<T, S> extends Seen ? never',
  '  : S extends readonly (infer E)[] ? T extends readonly (infer V)[] ? MissingKeys<Supplied<V>, E, Seen | Visit<T, S>> : never',
  '  : S extends object ? Exclude<keyof S & keyof Object, keyof T> | {',
  '      [K in keyof S & keyof T]: MissingKeys<Supplied<T[K]>, S[K], Seen | Visit<T, S>>',
  '    }[keyof S & keyof T] : never : never;',
];

const renderPreamble = (hasNoArgs: boolean): readonly string[] => [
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
  'type HasCompatibleTailParams<Fn> = Params<Fn> extends readonly []',
  '  ? true',
  '  : Fn extends (arg: FirstArg<Fn>) => unknown',
  '    ? true',
  '    : false;',
  ...(hasNoArgs
    ? [
        'type HasNoParams<Fn> = Params<Fn> extends readonly unknown[]',
        "  ? Params<Fn>['length'] extends 0",
        '    ? true',
        '    : false',
        '  : false;',
        'type AllowsNoArgsField<Fn, Args> = HasNoParams<Fn> extends true',
        '  ? HasCompatibleTailParams<Fn>',
        '  : IsMutuallyAssignable<Exclude<FirstArg<Fn>, undefined>, Args> extends true',
        '    ? IsOptionalArg<FirstArg<Fn>> extends true',
        '      ? HasCompatibleTailParams<Fn>',
        '      : false',
        '    : false;',
      ]
    : []),
];

const renderCheck = (
  check: ResolverCheck,
  index: number,
  out: string,
  checkKeys: boolean,
): readonly string[] => {
  const aliasBase = `_Check_${index}`;
  const source = quoteTsString(toResolverChecksImportSpecifier(out, check.sourceFile));
  const methodType = `import(${source}).${check.resolverName}[${quoteTsString(check.methodName)}]`;
  const fieldTypes = `Gql.${check.rootTypeName}.${check.fieldName}`;
  const actual = `ReturnType<${methodType}>`;
  const result = `${fieldTypes}.Result`;
  const args = check.hasArgs
    ? [
        `export type ${aliasBase}_args = AssertTrue<IsMutuallyAssignable<Exclude<FirstArg<${methodType}>, undefined>, ${fieldTypes}.Args>>;`,
        `export type ${aliasBase}_args_optional = AssertTrue<IsOptionalArg<FirstArg<${methodType}>>>;`,
        `export type ${aliasBase}_args_tail = AssertTrue<HasCompatibleTailParams<${methodType}>>;`,
      ]
    : [
        `export type ${aliasBase}_args = AssertTrue<AllowsNoArgsField<${methodType}, ${fieldTypes}.Args>>;`,
      ];
  return [
    ...args,
    `export type ${aliasBase}_return = AssertTrue<IsAssignable<${actual}, ${result} | ${fieldTypes}.AsyncResult>>;`,
    ...(checkKeys
      ? [
          `export type ${aliasBase}_keys = AssertTrue<IsAssignable<MissingKeys<Supplied<${actual}>, ${result}>,never>>;`,
        ]
      : []),
  ];
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const renderSchemaFirstResolverChecks = async (
  options: GenerateSchemaFirstResolverChecksOptions,
): Promise<string> => {
  const { checks, checkKeys } = await collectResolverChecks(options);
  const parts = [
    `// ${GENERATED_FILE_HEADER_MARKER}`,
    `import type { Gql } from ${quoteTsString(options.gqlTypesImport)};`,
    '',
    ...(checkKeys ? explicitKeyChecks : []),
    ...renderPreamble(checks.some((check) => !check.hasArgs)),
    '',
    ...checks.flatMap((check, index) => [...renderCheck(check, index, options.out, checkKeys), '']),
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
