import { resolve } from 'node:path';
import { getClassMetadata } from '@zeltjs/decorator-metadata';
import {
  getClassDeclarationForProgram,
  getOrCreateProgram,
} from '@zeltjs/decorator-metadata/inspect';
import { assertName, specifiedScalarTypes } from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef, resolveGraphqlArgs } from './analyze-gql-args.lib';
import type { GraphqlOperationMetadata, GraphqlResolverClass } from './graphql-metadata.lib';
import { readDirectOperationKind } from './graphql-metadata.lib';
import { analyzeGraphqlModels } from './graphql-model-analysis.lib';
import { arrayElement } from './graphql-model-checker.lib';
import type { ModelResolverInput } from './graphql-model-method.lib';
import { readResolverMember } from './graphql-model-method.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import { projectResolverOutput } from './graphql-output.lib';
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
  renderGraphqlDefinitions,
} from './type-to-graphql.lib';

type TS = typeof import('typescript');
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;

export type GenerateSdlOptions = {
  readonly tsconfig?: string;
  readonly schemaAdapter?: GraphqlSchemaAdapter;
  readonly schemaResolver?: GqlSchemaResolver;
  readonly scalarResolver?: GqlSchemaResolver;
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
};

type MethodMeta = ModelResolverInput['metadata']['methods'][number];

const isQueryData = (method: MethodMeta): boolean =>
  method.props.some((prop) => Reflect.get(prop, 'kind') === 'queryData');

const getOperationMetadata = (method: MethodMeta): GraphqlOperationMetadata | undefined => {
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

const isNullishTsType = (type: TSType, ts: TS): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

const unwrapPromiseType = (type: TSType, checker: TSTypeChecker): TSType =>
  type.getSymbol()?.getName() === 'Promise' ? (checker.getAwaitedType(type) ?? type) : type;

const getNamedTypeFromUnion = (
  members: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
): string | undefined => {
  for (const member of members) {
    if (isNullishTsType(member, ts)) continue;
    const name = getNamedTypeFromTsType(member, checker, ts);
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
): string | undefined => {
  const unwrapped = unwrapPromiseType(type, checker);

  if (unwrapped.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(unwrapped.types, checker, ts);
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(unwrapped)) {
    const itemType = arrayElement(unwrapped, { checker, ts });
    return itemType ? getNamedTypeFromTsType(itemType, checker, ts) : undefined;
  }

  return getOwnTypeName(unwrapped);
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

const buildRuntimeScalarRefs = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): NonNullable<GeneratedGraphqlRuntime['scalarRefs']> => {
  const scalarRefs: NonNullable<GeneratedGraphqlRuntime['scalarRefs']> = {};
  for (const [typeName, definition] of ctx.scalars.entries()) {
    scalarRefs[typeName] = definition.ref;
  }
  return scalarRefs;
};

const buildRuntimeScalars = (
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): NonNullable<GeneratedGraphqlRuntime['scalars']> => {
  const scalars: NonNullable<GeneratedGraphqlRuntime['scalars']> = {};
  for (const [typeName, definition] of ctx.scalars.entries()) {
    scalars[typeName] = definition.scalar;
  }
  return scalars;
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
  ref: GraphqlArgsSchemaRef | undefined,
  resolverName: string,
  methodName: string,
  options: GenerateSdlOptions,
): Promise<string> => {
  if (!ref) return '';
  if (!options.schemaAdapter) {
    throw new Error(`args() requires the schemaAdapter option: ${resolverName}.${methodName}`);
  }
  const args = await resolveGraphqlArgs(ref, options.schemaAdapter, options.schemaResolver);
  return renderGraphqlArgs(args);
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getDirectOperationMetadata
 */
const getDirectOperationMetadata = (method: MethodMeta, resolverName: string) => {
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

/** @throws {Error} */
const readDirectSignature = (input: ModelResolverInput, name: string) => {
  const member = readResolverMember(input.classNode, name, input);
  const location = `${input.resolver}.${name}`;
  if (!member) throw new Error(`Cannot inspect decorated GraphQL method ${location}`);
  const { declaration, symbol } = member;
  const signature = input.checker
    .getTypeOfSymbol(symbol)
    .getCallSignatures()
    .find((item) => item.getDeclaration() === declaration);
  if (signature) return { declaration, signature };
  const own =
    declaration.parent === input.classNode &&
    input.checker.getSignatureFromDeclaration(declaration);
  if (own) return { declaration, signature: own };
  throw new Error(`Cannot read a concrete GraphQL method signature for ${location}`);
};

/** @throws {Error} */
const registerAnalyzedMethod = async (
  method: MethodMeta,
  input: ModelResolverInput,
  state: AnalysisState,
  program: ResolverProgram,
  options: GenerateSdlOptions,
): Promise<void> => {
  if (typeof method.name !== 'string') return;
  const operation = getDirectOperationMetadata(method, input.resolver);
  if (!operation) return;
  const location = `${input.resolver}.${method.name}`;
  const { checker, ts } = program;
  const { declaration, signature } = readDirectSignature(input, method.name);
  const returnType = signature.getReturnType();
  const output = await projectResolverOutput(
    returnType,
    declaration,
    input.classNode,
    program,
    options,
  );
  if (output.kind !== 'ok') throw new Error(`${location}: ${output.reason}`);
  const firstParam = signature.getParameters()[0];
  const names: MethodTypeNames = {
    returnTypeName: getNamedTypeFromTsType(returnType, checker, ts),
    parentTypeName: firstParam
      ? getNamedTypeFromTsType(checker.getTypeOfSymbol(firstParam), checker, ts)
      : undefined,
  };
  const args = extractGraphqlArgsRef(declaration, declaration.getSourceFile(), ts);
  const argsRendered = await renderMethodArgs(args, input.resolver, method.name, options);
  registerResolverMethod(
    state,
    input.resolver,
    method.name,
    operation.fieldName ?? method.name,
    output.value,
    operation.kind,
    names,
    argsRendered,
  );
};

type ModelRenderContext = {
  readonly inputs: readonly ModelResolverInput[];
  readonly analysis: ReturnType<typeof analyzeGraphqlModels>;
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
 * @throws {Error} from graphql-sdl-generator.lib.ts:renderModelFields
 */
const renderModelFields = (context: ModelRenderContext, name: string): string[] => {
  const { analysis, state } = context;
  const lines: string[] = [];
  for (const [fieldName, field] of Object.entries(analysis.fields[name] ?? {})) {
    const binding = analysis.bindings[name]?.[fieldName];
    if (!binding) throw new Error(`Missing binding ${name}.${fieldName}`);
    if (field.kind === 'computed') {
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
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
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
  args: GraphqlArgsSchemaRef | undefined,
): Promise<void> => {
  const { analysis, options, state } = context;
  const field = analysis.fields['Query']?.[fieldName];
  if (field?.kind !== 'query') throw new Error(`Missing model query ${resolverName}.${methodName}`);
  if (state.roots.query.has(fieldName))
    throw new Error(`Duplicate GraphQL root field: ${fieldName}`);
  const renderedArgs = await renderMethodArgs(args, resolverName, methodName, options);
  state.roots.query.set(
    fieldName,
    `${renderedArgs}: ${renderGraphqlModelResult(field.target, field.shape)}`,
  );
  addRuntimeBinding(state.bindings, 'Query', fieldName, resolverName, methodName);
};

/** @throws {Error} */
const readMethodArgsRef = (input: ModelResolverInput, name: string) => {
  const member = readResolverMember(input.classNode, name, input);
  return (
    member &&
    extractGraphqlArgsRef(member.declaration, member.declaration.getSourceFile(), input.ts)
  );
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const registerModelQueries = async (context: ModelRenderContext): Promise<void> => {
  for (const input of context.inputs.filter((item) =>
    context.analysis.modelResolvers.has(item.resolver),
  )) {
    for (const method of input.metadata.methods.filter((method) => !isQueryData(method))) {
      const operation = getOperationMetadata(method);
      if (typeof method.name !== 'string' || operation?.kind !== 'query') continue;
      await registerModelQuery(
        context,
        input.resolver,
        method.name,
        operation.fieldName ?? method.name,
        readMethodArgsRef(input, method.name),
      );
    }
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

/** @throws {Error} */
const inspectModelResolver = (
  resolver: GraphqlResolverClass,
  program: ResolverProgram,
): ModelResolverInput => {
  const metadata = getClassMetadata(resolver);
  const result = getClassDeclarationForProgram(resolver, program);
  if (result.isErr()) {
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${result.error.message}`);
  }
  if (!metadata) throw new Error(`No GraphQL resolver metadata for ${resolver.name}`);
  return { resolver: resolver.name, metadata, classNode: result.value.node, ...program };
};

/** @throws {Error} */
const registerDirectResolvers = async ({
  inputs,
  state,
  program,
  options,
  modelResolvers,
}: {
  readonly inputs: readonly ModelResolverInput[];
  readonly state: AnalysisState;
  readonly program: ResolverProgram;
  readonly options: GenerateSdlOptions;
  readonly modelResolvers: ReadonlySet<string>;
}): Promise<void> => {
  for (const input of inputs) {
    for (const method of input.metadata.methods) {
      if (modelResolvers.has(input.resolver) && !isQueryData(method)) continue;
      await registerAnalyzedMethod(method, input, state, program, options);
    }
  }
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<AnalyzeResolversResult> => {
  const program = await loadResolverProgram(options);
  const inputs = resolvers.map((resolver) => inspectModelResolver(resolver, program));
  const analysis = analyzeGraphqlModels(inputs);
  const state: AnalysisState = {
    typeCtx: createGraphqlTypeContext(new Set(Object.keys(analysis.models))),
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
  await registerDirectResolvers({
    inputs,
    state,
    program,
    options,
    modelResolvers: analysis.modelResolvers,
  });
  const modelDefinitions = await renderModels({
    inputs,
    analysis,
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
      scalarRefs: buildRuntimeScalarRefs(state.typeCtx),
      scalars: buildRuntimeScalars(state.typeCtx),
      unions: buildRuntimeUnions(state.typeCtx),
      ...(state.typeCtx.unionDiscriminators.size > 0
        ? { unionDiscriminators: Object.fromEntries(state.typeCtx.unionDiscriminators) }
        : {}),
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
