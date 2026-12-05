import { resolve } from 'node:path';
import type {
  LinkedClassMetadata,
  LinkedMethodInfo,
  LinkedTypeInfo,
  TypeName,
} from '@zeltjs/decorator-metadata/inspect';
import { getLinkedTypeMetadata, getOrCreateProgram } from '@zeltjs/decorator-metadata/inspect';
import {
  assertName,
  buildSchema,
  GraphQLSchema,
  specifiedScalarTypes,
  validateSchema,
} from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef, resolveGraphqlArgs } from './analyze-gql-args.lib';
import type { GraphqlOperationMetadata, GraphqlResolverClass } from './graphql-metadata.lib';
import { readDirectOperationKind } from './graphql-metadata.lib';
import { analyzeGraphqlModels } from './graphql-model-analysis.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import type { OutputAnnotationContext } from './graphql-output-annotation.lib';
import { findGraphqlDeclaration, readGraphqlOutputType } from './graphql-output-annotation.lib';
import { readOwnEntry } from './graphql-record.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import { nameGraphqlType } from './graphql-type-name.lib';
import type { GraphqlSchemaAdapter } from './json-schema-to-graphql-args.lib';
import { renderGraphqlArgs } from './json-schema-to-graphql-args.lib';
import type { GraphqlOutputTypeInfo } from './type-to-graphql.lib';
import {
  addGraphqlResolverField,
  buildGraphqlRuntimeTypes,
  convertTypeInfoToGraphqlRef,
  createGraphqlTypeContext,
  declaredEnumName,
  declaredObjectName,
  isUnionType,
  recordGraphqlEnumField,
  renderGraphqlDefinitions,
} from './type-to-graphql.lib';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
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

type AnalyzeResolversResult = {
  readonly schemaSdl: string;
  readonly runtime: GeneratedGraphqlRuntime;
};

type MethodTypeNames = {
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
  readonly returnType: GraphqlOutputTypeInfo;
};

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

const isQueryData = (method: LinkedMethodInfo): boolean =>
  method.props.some((prop) => Reflect.get(prop, 'kind') === 'queryData');

const getOperationMetadata = (method: LinkedMethodInfo): GraphqlOperationMetadata | undefined => {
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

const findClassDeclaration = (
  sourceFile: import('typescript').SourceFile,
  className: string,
  ts: TS,
): TSClassDeclaration | undefined => {
  let found: TSClassDeclaration | undefined;

  const visit = (node: import('typescript').Node): void => {
    if (found) return;
    if (ts.isClassDeclaration(node) && node.name?.text === className) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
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

const annotationContext = (
  program: ResolverProgram,
  options: GenerateSdlOptions,
): OutputAnnotationContext => ({
  ...program,
  scalarResolver: options.scalarResolver ?? options.schemaResolver,
});

// The method is read where metadata found its signature, which for an inherited method is the
// base class. Its annotation is used only when metadata confirmed that it states the return type.
/** @throws {Error} */
const getMethodTypeNames = async (
  method: LinkedMethodInfo & { readonly name: string },
  program: ResolverProgram,
  options: GenerateSdlOptions,
): Promise<MethodTypeNames> => {
  const ctx = annotationContext(program, options);
  const declaration = findGraphqlDeclaration(method.declaration, method.name, ctx);
  const methodNode =
    declaration && program.ts.isMethodDeclaration(declaration) ? declaration : undefined;
  return {
    argsSchemaRef: methodNode
      ? extractGraphqlArgsRef(methodNode, methodNode.getSourceFile(), program.ts)
      : undefined,
    returnType: await readGraphqlOutputType(
      method.returnType,
      method.returnAnnotated ? methodNode?.type : undefined,
      ctx,
    ),
  };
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
  metadata: LinkedClassMetadata,
  { checker, program, ts }: ResolverProgram,
): ResolverClassNode | undefined => {
  if (!metadata.pos) return undefined;
  const sourceFile = program.getSourceFile(metadata.pos.sourceFile);
  if (!sourceFile) return undefined;

  const classNode = findClassDeclaration(sourceFile, resolver.name, ts);
  return classNode ? { classNode, checker, ts } : undefined;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const getResolverTypeNames = async (
  metadata: LinkedClassMetadata,
  program: ResolverProgram,
  options: GenerateSdlOptions,
): Promise<Map<string, MethodTypeNames>> => {
  const result = new Map<string, MethodTypeNames>();
  for (const method of metadata.methods) {
    if (typeof method.name !== 'string') continue;
    result.set(
      method.name,
      await getMethodTypeNames({ ...method, name: method.name }, program, options),
    );
  }
  return result;
};

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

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

// The SDL is what the server builds its schema from, and the server rejects every request when
// that schema is not valid. Building it here turns whatever the generator let through, such as a
// field name GraphQL reserves or a schema without a Query root, into a build error.
/** @throws {Error} */
const assertValidSdl = (schemaSdl: string): void => {
  const schema = schemaSdl === '' ? new GraphQLSchema({}) : buildSchema(schemaSdl);
  const errors = validateSchema(schema);
  if (errors.length === 0) return;
  const messages = errors.map((error) => error.message).join('\n');
  throw new Error(`Generated GraphQL schema is not valid:\n${messages}`);
};

type FieldMethod = {
  readonly resolverName: string;
  readonly methodName: string;
  readonly fieldName: string;
  readonly returnType: GraphqlOutputTypeInfo;
  readonly parent: TypeName;
};

type AnalysisState = {
  readonly typeCtx: ReturnType<typeof createGraphqlTypeContext>;
  readonly roots: RootFields;
  readonly bindings: RuntimeBindings;
  /** @ResolveField methods, attached once the types that output fields publish are known. */
  readonly fieldMethods: FieldMethod[];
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
  argsRendered: string,
): void => {
  const fields = kind === 'query' ? state.roots.query : state.roots.mutation;
  const rootTypeName = kind === 'query' ? 'Query' : 'Mutation';
  const ref = convertTypeInfoToGraphqlRef(
    returnType,
    state.typeCtx,
    declaredEnumName(returnType) ??
      (declaredObjectName(returnType) ? undefined : fallbackTypeName(fieldName)),
    `${rootTypeName}.${fieldName}`,
  );
  const rendered = `${argsRendered}: ${renderType(ref)}`;
  const existing = fields.get(fieldName);
  if (existing && existing !== rendered) {
    throw new Error(`Duplicate GraphQL root field with incompatible type: ${fieldName}`);
  }
  fields.set(fieldName, rendered);
  recordGraphqlEnumField(state.typeCtx, rootTypeName, fieldName, ref);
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
  parentType: LinkedTypeInfo | undefined,
): void => {
  const parent = parentType ? declaredObjectName(parentType) : undefined;
  if (!parent) {
    const requirement =
      parentType && isUnionType(parentType)
        ? 'requires an object type as its parent, not a union'
        : 'requires named parent type';
    throw new Error(`@ResolveField() ${resolverName}.${methodName} ${requirement}`);
  }
  state.fieldMethods.push({ resolverName, methodName, fieldName, returnType, parent });
};

/** @throws {Error} */
const attachFieldMethod = (state: AnalysisState, method: FieldMethod): boolean => {
  const { resolverName, methodName, fieldName, returnType, parent } = method;
  const parentTypeName = addGraphqlResolverField(
    state.typeCtx,
    parent,
    fieldName,
    returnType,
    declaredEnumName(returnType),
  );
  if (parentTypeName === undefined) return false;
  addRuntimeBinding(state.bindings, parentTypeName, fieldName, resolverName, methodName);
  return true;
};

// A @ResolveField adds a field to a type that an output field publishes. The type one field
// method returns may be the parent of another, so methods are attached until none is left that
// has its parent. A parent that never appears would be a type no query can reach.
/** @throws {Error} */
const attachFieldMethods = (state: AnalysisState): void => {
  let pending: readonly FieldMethod[] = state.fieldMethods;
  for (;;) {
    const waiting = pending.filter((method) => !attachFieldMethod(state, method));
    if (waiting.length === 0) return;
    const [orphan] = waiting;
    if (orphan && waiting.length === pending.length) {
      throw new Error(
        `@ResolveField() ${orphan.resolverName}.${orphan.methodName}: its parent ${orphan.parent.text} is the GraphQL type ${nameGraphqlType(orphan.parent)}, which no query, mutation or field returns. Use the type an output field returns as the parent.`,
      );
    }
    pending = waiting;
  }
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
  parentType: LinkedTypeInfo | undefined,
  argsRendered: string,
): void => {
  if (kind === 'resolveField') {
    if (argsRendered !== '') {
      throw new Error(
        `args() on @ResolveField() is not supported yet: ${resolverName}.${methodName}`,
      );
    }
    registerFieldMethod(state, resolverName, methodName, fieldName, returnType, parentType);
    return;
  }
  registerRootMethod(state, resolverName, methodName, fieldName, returnType, kind, argsRendered);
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

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:getDirectOperationMetadata
 */
const getDirectOperationMetadata = (method: LinkedMethodInfo, resolverName: string) => {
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
  method: LinkedMethodInfo,
  resolverName: string,
  state: AnalysisState,
  methodTypeNames: ReadonlyMap<string, MethodTypeNames>,
  options: GenerateSdlOptions,
): Promise<void> => {
  if (typeof method.name !== 'string') return;
  const operation = getDirectOperationMetadata(method, resolverName);
  if (!operation) return;
  const names = methodTypeNames.get(method.name);
  if (!names) return;
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  registerResolverMethod(
    state,
    resolverName,
    method.name,
    operation.fieldName ?? method.name,
    names.returnType,
    operation.kind,
    method.params[0]?.type,
    argsRendered,
  );
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const inspectResolver = async (
  resolver: GraphqlResolverClass,
  options: GenerateSdlOptions,
): Promise<LinkedClassMetadata> => {
  const result = await getLinkedTypeMetadata(
    toInspectableClass(resolver),
    options.tsconfig ? { tsconfig: options.tsconfig } : {},
  );
  if (result.isErr()) {
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${result.error.message}`);
  }
  return result.value;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolver = async (
  resolver: GraphqlResolverClass,
  metadata: LinkedClassMetadata,
  state: AnalysisState,
  program: ResolverProgram,
  options: GenerateSdlOptions,
  dataOnly: boolean,
): Promise<void> => {
  const methodTypeNames = await getResolverTypeNames(metadata, program, options);

  for (const method of metadata.methods) {
    if (dataOnly && !isQueryData(method)) continue;
    await registerAnalyzedMethod(method, resolver.name, state, methodTypeNames, options);
  }
};

type ModelRenderContext = {
  readonly inputs: readonly import('./graphql-model-analysis.lib').ModelResolverInput[];
  readonly analysis: ReturnType<typeof analyzeGraphqlModels>;
  readonly program: ResolverProgram;
  readonly options: GenerateSdlOptions;
  readonly state: AnalysisState;
};

/**
 * @throws {Error} from graphql-sdl-generator.lib.ts:assertModelNameAvailable
 */
const assertModelNameAvailable = (name: string, state: AnalysisState): void => {
  assertName(name);
  const reserved = [
    'Query',
    'Mutation',
    'Subscription',
    ...specifiedScalarTypes.map((type) => type.name),
  ];
  const owner = state.typeCtx.registry.get(name)?.kind;
  if (reserved.includes(name) || (owner !== undefined && owner !== 'model')) {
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
  if (!input) throw new Error(`Missing resolver ${resolverName}`);
  return getResolverTypeNames(input.metadata, context.program, context.options);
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
  for (const input of context.inputs.filter((item) =>
    context.analysis.modelResolvers.has(item.resolver),
  )) {
    const methodNames = await getModelMethodNames(context, input.resolver);
    for (const method of input.metadata.methods.filter((method) => !isQueryData(method))) {
      const operation = getOperationMetadata(method);
      if (typeof method.name !== 'string' || operation?.kind !== 'query') continue;
      await registerModelQuery(
        context,
        input.resolver,
        method.name,
        operation.fieldName ?? method.name,
        methodNames.get(method.name),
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

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const inspectModelResolver = async (
  resolver: GraphqlResolverClass,
  program: ResolverProgram,
  options: GenerateSdlOptions,
) => {
  const metadata = await inspectResolver(resolver, options);
  const found = findResolverClassNode(resolver, metadata, program);
  if (!found) throw new Error(`Cannot inspect GraphQL resolver ${resolver.name}`);
  return { resolver: resolver.name, metadata, ...found };
};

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
  const state: AnalysisState = {
    typeCtx: createGraphqlTypeContext(new Set(Object.keys(analysis.models))),
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
    fieldMethods: [],
  };
  for (const [index, resolver] of resolvers.entries()) {
    const input = inputs[index];
    if (!input) continue;
    await analyzeResolver(
      resolver,
      input.metadata,
      state,
      program,
      options,
      analysis.modelResolvers.has(resolver.name),
    );
  }
  attachFieldMethods(state);
  const modelDefinitions = await renderModels({ inputs, analysis, program, options, state });
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...modelDefinitions,
  ]);
  assertValidSdl(schemaSdl);
  return {
    schemaSdl,
    runtime: {
      schemaSdl,
      bindings: state.bindings,
      ...(Object.keys(analysis.models).length
        ? { models: analysis.models, modelFields: analysis.fields }
        : {}),
      ...buildGraphqlRuntimeTypes(state.typeCtx),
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
