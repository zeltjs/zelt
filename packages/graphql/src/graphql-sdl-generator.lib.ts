import { resolve } from 'node:path';
import type { ClassMetadata, MethodInfo } from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import { assertName, specifiedScalarTypes } from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef, resolveGraphqlArgs } from './analyze-gql-args.lib';
import type { AnyGqlScalar } from './gql-scalar.lib';
import { indexGqlScalars } from './gql-scalar.lib';
import { readDirectOutput } from './graphql-direct-output.lib';
import type { GraphqlOperationMetadata, GraphqlResolverClass } from './graphql-metadata.lib';
import { readDirectOperationKind } from './graphql-metadata.lib';
import type { GraphqlModelValue } from './graphql-model.types';
import { analyzeGraphqlModels } from './graphql-model-analysis.lib';
import type { Result } from './graphql-model-read.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import { customScalarNames } from './graphql-model-value.lib';
import { readOwnEntry } from './graphql-record.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import type { GraphqlSchemaAdapter } from './json-schema-to-graphql-args.lib';
import { renderGraphqlArgs } from './json-schema-to-graphql-args.lib';
import type { GraphqlOutputTypeInfo } from './type-to-graphql.lib';
import {
  addEnumFieldMappingForType,
  addGraphqlField,
  convertTypeInfoToGraphqlRef,
  createGraphqlTypeContext,
  ensureScalar,
  renderGraphqlDefinitions,
} from './type-to-graphql.lib';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
type TSMethodDeclaration = import('typescript').MethodDeclaration;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSTypeReference = import('typescript').TypeReference;
type TSSignature = import('typescript').Signature;

export type GenerateSdlOptions = {
  readonly tsconfig?: string;
  readonly schemaAdapter?: GraphqlSchemaAdapter;
  readonly schemaResolver?: GqlSchemaResolver;
  /** The scalars registered with `graphql({ scalars })`; branded types resolve against them. */
  readonly scalars?: readonly AnyGqlScalar[];
};

type OperationKind = 'query' | 'mutation' | 'resolveField';

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

type RuntimeBindings = Record<
  string,
  Record<string, { readonly resolver: string; readonly method: string }>
>;

type RuntimeEnumFields = Record<string, Record<string, Readonly<Record<string, string>>>>;

type RuntimeUnionFields = Record<string, Record<string, string[]>>;

type AnalyzeResolversResult = {
  readonly schemaSdl: string;
  readonly runtime: GeneratedGraphqlRuntime;
};

type MethodTypeNames = {
  readonly returnTypeName: string | undefined;
  readonly parentTypeName: string | undefined;
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
  readonly returnType: Result<GraphqlOutputTypeInfo>;
};

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

// ts.Type does not expose typeArguments structurally; the TypeReference shape
// is only known after the array/reference checks performed by the callers.
function narrowToTypeReference(type: TSType): TSTypeReference;
function narrowToTypeReference(type: TSType): TSType {
  return type;
}

const getOperationMetadata = (method: MethodInfo): GraphqlOperationMetadata | undefined => {
  for (const prop of method.props) {
    const kind = readDirectOperationKind(Reflect.get(prop, 'kind'));
    if (kind) {
      const fieldName: unknown = Reflect.get(prop, 'fieldName');
      return {
        kind,
        ...(typeof fieldName === 'string' ? { fieldName } : {}),
      };
    }
  }
  return undefined;
};

const renderType = (ref: { readonly type: string; readonly nullable: boolean }): string =>
  ref.nullable ? ref.type : `${ref.type}!`;

// Locate the class by the position decorator-metadata recorded for its `class` keyword: a file
// may declare several classes with the same name (factories, per-test classes).
const findClassDeclaration = (
  sourceFile: import('typescript').SourceFile,
  position: { readonly line: number; readonly column: number },
  ts: TS,
): TSClassDeclaration | undefined => {
  const offset = ts.getPositionOfLineAndCharacter(
    sourceFile,
    position.line - 1,
    position.column - 1,
  );
  const visit = (node: import('typescript').Node): TSClassDeclaration | undefined => {
    if (offset < node.getStart(sourceFile) || offset >= node.getEnd()) return undefined;
    const keyword = ts.isClassDeclaration(node)
      ? node.getChildren(sourceFile).find((child) => child.kind === ts.SyntaxKind.ClassKeyword)
      : undefined;
    if (ts.isClassDeclaration(node) && keyword?.getStart(sourceFile) === offset) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sourceFile);
};

const isNullishTsType = (type: TSType, ts: TS): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

const getTypeArguments = (type: TSType): readonly TSType[] =>
  narrowToTypeReference(type).typeArguments ?? [];

// Checks the target symbol instead of the rendered type text so aliased
// promises (type AliasedPromise = Promise<T>) unwrap too.
const unwrapPromiseType = (type: TSType, _checker: TSTypeChecker): TSType => {
  if (type.getSymbol()?.getName() !== 'Promise') return type;
  return getTypeArguments(type)[0] ?? type;
};

const getNamedTypeFromUnion = (
  members: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSType>,
): string | undefined => {
  for (const member of members) {
    if (isNullishTsType(member, ts)) continue;
    const name = getNamedTypeFromTsType(member, checker, ts, seen);
    if (name) return name;
  }
  return undefined;
};

const getOwnTypeName = (type: TSType): string | undefined => {
  const aliasName = type.aliasSymbol?.getName();
  if (aliasName) return aliasName;

  const symbolName = type.getSymbol()?.getName();
  return symbolName && symbolName !== '__type' ? symbolName : undefined;
};

const getNamedTypeFromTsType = (
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSType> = new Set(),
): string | undefined => {
  // A recursive array type (`type Loop = Loop[]`) would otherwise be unwrapped forever.
  if (seen.has(type)) return undefined;
  const unwrapped = unwrapPromiseType(type, checker);

  if (unwrapped.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(
      unwrapped.types,
      checker,
      ts,
      new Set([...seen, type]),
    );
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(unwrapped)) {
    const itemType = getTypeArguments(unwrapped)[0];
    return itemType
      ? getNamedTypeFromTsType(itemType, checker, ts, new Set([...seen, type]))
      : undefined;
  }

  return getOwnTypeName(unwrapped);
};

// Read through the instance type so methods inherited from a base class are found too.
const findMethodSymbol = (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
): import('typescript').Symbol | undefined => {
  const classSymbol = classNode.name ? checker.getSymbolAtLocation(classNode.name) : undefined;
  if (!classSymbol) return undefined;
  return checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(classSymbol), methodName);
};

const findMethod = (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
  ts: TS,
): { readonly node: TSMethodDeclaration; readonly signature: TSSignature } | undefined => {
  const method = findMethodSymbol(classNode, methodName, checker);
  // GraphQL calls the implementation, so an overloaded method is read from the declaration with
  // a body; otherwise the instance type's signature keeps a generic base class's type arguments.
  const node = method?.declarations
    ?.flatMap((declaration) => (ts.isMethodDeclaration(declaration) ? [declaration] : []))
    .find((declaration) => declaration.body !== undefined);
  if (!method || !node) return undefined;
  const signatures = checker.getTypeOfSymbol(method).getCallSignatures();
  const signature =
    signatures.length > 1 ? checker.getSignatureFromDeclaration(node) : signatures[0];
  return signature ? { node, signature } : undefined;
};

/** @throws {Error} from analyze-gql-args.lib.ts:extractGraphqlArgsRef */
const getMethodTypeNames = (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
  ts: TS,
): MethodTypeNames | undefined => {
  const method = findMethod(classNode, methodName, checker, ts);
  if (!method) return undefined;
  const tsReturnType = method.signature.getReturnType();
  const firstParam = method.signature.getParameters()[0];
  return {
    returnTypeName: getNamedTypeFromTsType(tsReturnType, checker, ts),
    parentTypeName: firstParam
      ? getNamedTypeFromTsType(checker.getTypeOfSymbol(firstParam), checker, ts)
      : undefined,
    argsSchemaRef: extractGraphqlArgsRef(method.node, method.node.getSourceFile(), ts),
    returnType: readDirectOutput(tsReturnType, { checker, ts }),
  };
};

type ResolverClassNode = {
  readonly classNode: TSClassDeclaration;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

type ResolverProgram = {
  readonly program: import('typescript').Program;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

// One generation reads every resolver through one Program: model types are compared by identity,
// and a cache cleared by a concurrent generation must not split them across Programs.
/** @throws {Error | UnsupportedTypeScriptVersionError} */
const loadResolverProgram = async (options: GenerateSdlOptions): Promise<ResolverProgram> => {
  const programResult = await getOrCreateProgram(resolve(options.tsconfig ?? 'tsconfig.json'));
  if (programResult.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${programResult.error.message}`);
  }
  return programResult.value;
};

const findResolverClassNode = (
  resolver: GraphqlResolverClass,
  metadata: ClassMetadata,
  { checker, program, ts }: ResolverProgram,
): ResolverClassNode | undefined => {
  if (!metadata.pos) return undefined;
  const sourceFile = program.getSourceFile(metadata.pos.sourceFile);
  if (!sourceFile) return undefined;

  const classNode = findClassDeclaration(sourceFile, metadata.pos, ts);
  return classNode?.name?.text === resolver.name ? { classNode, checker, ts } : undefined;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const getResolverTypeNames = (
  resolver: GraphqlResolverClass,
  metadata: ClassMetadata,
  program: ResolverProgram,
): Map<string, MethodTypeNames> => {
  const found = findResolverClassNode(resolver, metadata, program);
  if (!found) return new Map();

  const result = new Map<string, MethodTypeNames>();
  for (const method of metadata.methods) {
    if (typeof method.name !== 'string') continue;
    const names = getMethodTypeNames(found.classNode, method.name, found.checker, found.ts);
    if (names) result.set(method.name, names);
  }
  return result;
};

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:addRootField
 */
const addRootField = (
  fields: Map<string, string>,
  fieldName: string,
  type: GraphqlOutputTypeInfo,
  typeNameHint: string | undefined,
  argsRendered: string,
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): void => {
  const ref = convertTypeInfoToGraphqlRef(type, ctx, typeNameHint ?? fallbackTypeName(fieldName));
  const rendered = `${argsRendered}: ${renderType(ref)}`;
  const existing = fields.get(fieldName);
  if (existing && existing !== rendered) {
    throw new Error(`Duplicate GraphQL root field with incompatible type: ${fieldName}`);
  }
  fields.set(fieldName, rendered);
};

/** @throws {Error} */
const addRuntimeBinding = (
  bindings: RuntimeBindings,
  typeName: string,
  fieldName: string,
  resolverName: string,
  methodName: string,
): void => {
  const typeBindings = readOwnEntry(bindings, typeName) ?? {};
  const existing = readOwnEntry(typeBindings, fieldName);
  const next = { resolver: resolverName, method: methodName };
  if (existing && (existing.resolver !== next.resolver || existing.method !== next.method)) {
    throw new Error(`Duplicate GraphQL runtime binding: ${typeName}.${fieldName}`);
  }
  bindings[typeName] = { ...typeBindings, [fieldName]: next };
};

const printRoot = (name: 'Query' | 'Mutation', fields: Map<string, string>): string | undefined => {
  if (fields.size === 0) return undefined;
  const lines = [...fields.entries()].map(([fieldName, suffix]) => `  ${fieldName}${suffix}`);
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

const buildSdl = (roots: RootFields, definitions: readonly string[]): string => {
  const parts = [
    printRoot('Query', roots.query),
    printRoot('Mutation', roots.mutation),
    ...definitions,
  ].flatMap((part) => (part === undefined ? [] : [part]));

  return parts.length > 0 ? `${parts.join('\n\n')}\n` : '';
};

const buildRuntimeEnumFields = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): RuntimeEnumFields => {
  const enumFields: RuntimeEnumFields = {};
  for (const [typeName, fields] of ctx.enumFields.entries()) {
    enumFields[typeName] = Object.fromEntries(fields.entries());
  }
  return enumFields;
};

const buildRuntimeUnions = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): RuntimeUnionFields => {
  const unions: RuntimeUnionFields = {};
  for (const [typeName, fields] of ctx.unionFields.entries()) {
    unions[typeName] = Object.fromEntries(
      [...fields.entries()].map(([memberName, memberFields]) => [memberName, [...memberFields]]),
    );
  }
  return unions;
};

type AnalysisState = {
  readonly typeCtx: ReturnType<typeof createGraphqlTypeContext>;
  readonly roots: RootFields;
  readonly bindings: RuntimeBindings;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:addRuntimeBinding
 */
const registerRootMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  kind: 'query' | 'mutation',
  names: MethodTypeNames | undefined,
  argsRendered: string,
): void => {
  const fields = kind === 'query' ? state.roots.query : state.roots.mutation;
  const rootTypeName = kind === 'query' ? 'Query' : 'Mutation';
  addRootField(fields, fieldName, returnType, names?.returnTypeName, argsRendered, state.typeCtx);
  addEnumFieldMappingForType(state.typeCtx, rootTypeName, fieldName, returnType);
  addRuntimeBinding(state.bindings, rootTypeName, fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerFieldMethod
 */
const registerFieldMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  names: MethodTypeNames | undefined,
): void => {
  if (!names?.parentTypeName) {
    throw new Error(`@ResolveField() ${resolverName}.${methodName} requires named parent type`);
  }
  addGraphqlField(state.typeCtx, names.parentTypeName, fieldName, returnType, names.returnTypeName);
  addRuntimeBinding(state.bindings, names.parentTypeName, fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerResolverMethod
 */
const registerResolverMethod = (
  state: AnalysisState,
  resolverName: string,
  methodName: string,
  fieldName: string,
  returnType: GraphqlOutputTypeInfo,
  kind: OperationKind,
  names: MethodTypeNames | undefined,
  argsRendered: string,
): void => {
  if (kind === 'resolveField') {
    if (argsRendered !== '') {
      throw new Error(
        `args() on @ResolveField() is not supported yet: ${resolverName}.${methodName}`,
      );
    }
    registerFieldMethod(state, resolverName, methodName, fieldName, returnType, names);
    return;
  }
  registerRootMethod(
    state,
    resolverName,
    methodName,
    fieldName,
    returnType,
    kind,
    names,
    argsRendered,
  );
};

/** @throws {Error} */
const renderMethodArgs = async (
  names: MethodTypeNames | undefined,
  resolverName: string,
  methodName: string,
  options: GenerateSdlOptions,
): Promise<string> => {
  const ref = names?.argsSchemaRef;
  if (!ref) return '';
  if (!options.schemaAdapter) {
    throw new Error(`args() requires the schemaAdapter option: ${resolverName}.${methodName}`);
  }
  const args = await resolveGraphqlArgs(ref, options.schemaAdapter, options.schemaResolver);
  return renderGraphqlArgs(args);
};

const buildInspectOptions = (
  options: GenerateSdlOptions,
): Parameters<typeof getTypeMetadata>[1] => ({
  ...(options.tsconfig ? { tsconfig: options.tsconfig } : {}),
  expandStrategy: 'always',
});

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getDirectOperationMetadata
 */
const getDirectOperationMetadata = (method: MethodInfo, resolverName: string) => {
  const hasModelOperation = method.props.some((prop) => {
    const kind: unknown = Reflect.get(prop, 'kind');
    return kind === 'relation' || kind === 'resolveMultiField';
  });
  if (hasModelOperation) {
    throw new Error(`Unexpected model operation: ${resolverName}.${String(method.name)}`);
  }
  const operation = getOperationMetadata(method);
  if (!operation) return undefined;
  if (
    operation.kind !== 'query' &&
    operation.kind !== 'mutation' &&
    operation.kind !== 'resolveField'
  ) {
    throw new Error(`Unexpected model operation: ${resolverName}.${String(method.name)}`);
  }
  return { ...operation, kind: operation.kind };
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerResolverMethod
 */
const registerAnalyzedMethod = async (
  method: MethodInfo,
  resolverName: string,
  state: AnalysisState,
  methodTypeNames: ReadonlyMap<string, MethodTypeNames>,
  options: GenerateSdlOptions,
): Promise<void> => {
  if (typeof method.name !== 'string') return;
  const operation = getDirectOperationMetadata(method, resolverName);
  if (!operation) return;
  const names = methodTypeNames.get(method.name);
  if (!names) {
    throw new Error(
      `Cannot read GraphQL resolver method ${resolverName}.${method.name} from the TypeScript program`,
    );
  }
  if (names.returnType.kind === 'rejected') {
    throw new Error(
      `Unsupported GraphQL output of ${resolverName}.${method.name}: ${names.returnType.reason}`,
    );
  }
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  registerResolverMethod(
    state,
    resolverName,
    method.name,
    operation.fieldName ?? method.name,
    names.returnType.value,
    operation.kind,
    names,
    argsRendered,
  );
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolver = async (
  resolver: GraphqlResolverClass,
  state: AnalysisState,
  program: ResolverProgram,
  options: GenerateSdlOptions,
  modelMethods: ReadonlySet<string>,
): Promise<void> => {
  const metadataResult = await getTypeMetadata(
    toInspectableClass(resolver),
    buildInspectOptions(options),
  );
  if (metadataResult.isErr()) {
    const err = metadataResult.error;
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${err.message}`);
  }

  const metadata = metadataResult.value;
  const methodTypeNames = getResolverTypeNames(resolver, metadata, program);

  for (const method of metadata.methods) {
    if (typeof method.name === 'string' && modelMethods.has(method.name)) continue;
    await registerAnalyzedMethod(method, resolver.name, state, methodTypeNames, options);
  }
};

type ModelRenderContext = {
  readonly inputs: readonly import('./graphql-model-analysis.lib').ModelResolverInput[];
  readonly analysis: ReturnType<typeof analyzeGraphqlModels>;
  readonly resolvers: readonly GraphqlResolverClass[];
  readonly program: ResolverProgram;
  readonly options: GenerateSdlOptions;
  readonly state: AnalysisState;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:assertModelNameAvailable
 */
const assertModelNameAvailable = (name: string, state: AnalysisState): void => {
  const { objects, enums, scalars, unions } = state.typeCtx;
  assertName(name);
  const reserved = [
    'Query',
    'Mutation',
    'Subscription',
    ...specifiedScalarTypes.map((type) => type.name),
  ];
  if (
    reserved.includes(name) ||
    objects.has(name) ||
    enums.has(name) ||
    scalars.has(name) ||
    unions.has(name)
  ) {
    throw new Error(`Duplicate GraphQL type: ${name}`);
  }
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getModelMethodNames
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const getModelMethodNames = async (
  context: ModelRenderContext,
  resolverName: string,
): Promise<ReadonlyMap<string, MethodTypeNames>> => {
  const input = context.inputs.find((item) => item.resolver === resolverName);
  const resolver = context.resolvers.find((item) => item.name === resolverName);
  if (!input || !resolver) throw new Error(`Missing resolver ${resolverName}`);
  return getResolverTypeNames(resolver, input.metadata, context.program);
};

/** @throws {Error} */
const declareModelScalars = (state: AnalysisState, value: GraphqlModelValue): void => {
  for (const name of customScalarNames(value)) ensureScalar(state.typeCtx, name);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:renderModelFields
 */
const renderModelFields = (context: ModelRenderContext, name: string): string[] => {
  const { analysis, state } = context;
  const lines: string[] = [];
  for (const [fieldName, field] of Object.entries(analysis.fields[name] ?? {})) {
    const binding = analysis.bindings[name]?.[fieldName];
    if (!binding) throw new Error(`Missing binding ${name}.${fieldName}`);
    if (field.kind === 'computed') {
      declareModelScalars(state, field.value);
      lines.push(`  ${fieldName}: ${renderGraphqlModelValue(field.value)}`);
    } else if (field.kind === 'relation') {
      lines.push(`  ${fieldName}: ${renderGraphqlModelResult(field.target, field.shape)}`);
    }
    addRuntimeBinding(state.bindings, name, fieldName, binding.resolver, binding.method);
  }
  return lines;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:renderModelFields
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const renderModelDefinition = async (
  context: ModelRenderContext,
  name: string,
  model: import('./graphql-model.types').GraphqlModelDefinition,
): Promise<string> => {
  assertModelNameAvailable(name, context.state);
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => {
      declareModelScalars(context.state, property.value);
      return `  ${property.name}: ${renderGraphqlModelProperty(property)}`;
    });
  lines.push(...renderModelFields(context, name));
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 */
const registerModelQuery = async (
  context: ModelRenderContext,
  resolverName: string,
  methodName: string,
  fieldName: string,
  names: MethodTypeNames | undefined,
): Promise<void> => {
  const { analysis, options, state } = context;
  const field = analysis.fields['Query']?.[fieldName];
  if (field?.kind !== 'query') throw new Error(`Missing model query ${resolverName}.${methodName}`);
  if (state.roots.query.has(fieldName))
    throw new Error(`Duplicate GraphQL root field: ${fieldName}`);
  const args = await renderMethodArgs(names, resolverName, methodName, options);
  state.roots.query.set(
    fieldName,
    `${args}: ${renderGraphqlModelResult(field.target, field.shape)}`,
  );
  addRuntimeBinding(state.bindings, 'Query', fieldName, resolverName, methodName);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const registerModelQueries = async (context: ModelRenderContext): Promise<void> => {
  const namesByResolver = new Map<string, ReadonlyMap<string, MethodTypeNames>>();
  for (const [fieldName, binding] of Object.entries(context.analysis.bindings['Query'] ?? {})) {
    const names =
      namesByResolver.get(binding.resolver) ??
      (await getModelMethodNames(context, binding.resolver));
    namesByResolver.set(binding.resolver, names);
    await registerModelQuery(
      context,
      binding.resolver,
      binding.method,
      fieldName,
      names.get(binding.method),
    );
  }
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const renderModels = async (context: ModelRenderContext): Promise<string[]> => {
  const definitions: string[] = [];
  for (const [name, model] of Object.entries(context.analysis.models)) {
    definitions.push(await renderModelDefinition(context, name, model));
  }
  for (const name of Object.keys(context.analysis.models)) {
    assertModelNameAvailable(name, context.state);
  }
  await registerModelQueries(context);
  return definitions;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const inspectModelResolver = async (
  resolver: GraphqlResolverClass,
  program: ResolverProgram,
  options: GenerateSdlOptions,
) => {
  const result = await getTypeMetadata(toInspectableClass(resolver), buildInspectOptions(options));
  if (result.isErr()) {
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${result.error.message}`);
  }
  const found = findResolverClassNode(resolver, result.value, program);
  if (!found) throw new Error(`Cannot inspect GraphQL resolver ${resolver.name}`);
  return { resolver: resolver.name, metadata: result.value, ...found };
};

/** @throws {Error} */
const createAnalysisState = (
  modelNames: readonly string[],
  options: GenerateSdlOptions,
): AnalysisState => ({
  typeCtx: createGraphqlTypeContext(
    new Set(modelNames),
    new Set(indexGqlScalars(options.scalars ?? []).keys()),
  ),
  roots: { query: new Map(), mutation: new Map() },
  bindings: {},
});

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<AnalyzeResolversResult> => {
  const program = await loadResolverProgram(options);
  const inputs = await Promise.all(
    resolvers.map((resolver) => inspectModelResolver(resolver, program, options)),
  );
  const analysis = analyzeGraphqlModels(inputs);
  const state = createAnalysisState(Object.keys(analysis.models), options);
  for (const resolver of resolvers) {
    await analyzeResolver(
      resolver,
      state,
      program,
      options,
      analysis.modelMethods.get(resolver.name) ?? new Set(),
    );
  }
  const modelDefinitions = await renderModels({
    inputs,
    analysis,
    resolvers,
    program,
    options,
    state,
  });
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...modelDefinitions,
  ]);
  return {
    schemaSdl,
    runtime: {
      schemaSdl,
      bindings: state.bindings,
      ...(Object.keys(analysis.models).length
        ? { models: analysis.models, modelFields: analysis.fields }
        : {}),
      enumFields: buildRuntimeEnumFields(state.typeCtx),
      unions: buildRuntimeUnions(state.typeCtx),
    },
  };
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateSdlForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<string> => {
  const result = await analyzeResolvers(resolvers, options);
  return result.schemaSdl;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const result = await analyzeResolvers(resolvers, options);
  return result.runtime;
};
