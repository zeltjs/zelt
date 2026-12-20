import type { MethodInfo } from '@zeltjs/decorator-metadata/inspect';
import { assertName, specifiedScalarTypes } from 'graphql';
import type {
  GraphqlOperationMetadata,
  GraphqlResolverClass,
} from '../../authoring/graphql.decorator';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from '../../runtime/model.types';
import type { GeneratedGraphqlRuntime } from '../../runtime/prebuilt/manifest.types';
import { addRuntimeBinding, readDirectOperationKind } from '../bindings/main';
import { renderGraphqlArgs } from './arguments/codegen';
import { resolveGraphqlArgs } from './arguments/main';
import { inspectResolvers, readMethodTypes } from './inspection/main';
import type { MethodTypeNames } from './inspection/method.types';
import type { ModelAnalysis } from './model/codegen';
import { analyzeGraphqlModels } from './model/codegen';
import type { ModelResolverInput } from './model/resolver.types';
import type { GenerateSdlOptions } from './options.types';
import type { GraphqlOutputTypeInfo } from './output/codegen';
import {
  addEnumFieldMappingForType,
  addGraphqlField,
  convertTypeInfoToGraphqlRef,
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
} from './output/codegen';

type MethodTypes = ReadonlyMap<string, MethodTypeNames>;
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

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

/**
 * @throws {Error} from codegen.ts:addRootField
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
 * @throws {Error} from main.ts:addRuntimeBinding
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
  addRuntimeBinding(state.bindings, rootTypeName, fieldName, {
    resolver: resolverName,
    method: methodName,
  });
};

/**
 * @throws {Error} from codegen.ts:registerFieldMethod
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
  addRuntimeBinding(state.bindings, names.parentTypeName, fieldName, {
    resolver: resolverName,
    method: methodName,
  });
};

/**
 * @throws {Error} from codegen.ts:registerResolverMethod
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

/**
 * @throws {Error} from codegen.ts:getDirectOperationMetadata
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
 * @throws {Error} from codegen.ts:registerResolverMethod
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
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  registerResolverMethod(
    state,
    resolverName,
    method.name,
    operation.fieldName ?? method.name,
    names?.returnType ?? method.returnType,
    operation.kind,
    names,
    argsRendered,
  );
};

/** @throws {Error} */
const registerDirectMethods = async (
  inputs: readonly ModelResolverInput[],
  modelMethodsByResolver: ModelAnalysis['modelMethods'],
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<ReadonlyMap<string, MethodTypes>> => {
  const methodTypes = new Map<string, MethodTypes>();
  for (const input of inputs) {
    const names = await readMethodTypes(input, options);
    methodTypes.set(input.resolver, names);
    const modelMethods = modelMethodsByResolver.get(input.resolver);
    for (const method of input.metadata.methods) {
      if (typeof method.name === 'string' && modelMethods?.has(method.name)) continue;
      await registerAnalyzedMethod(method, input.resolver, state, names, options);
    }
  }
  return methodTypes;
};

type ModelRenderContext = {
  readonly methodTypes: ReadonlyMap<string, MethodTypes>;
  readonly analysis: ModelAnalysis;
  readonly options: GenerateSdlOptions;
  readonly state: AnalysisState;
};
/**
 * @throws {Error} from codegen.ts:assertModelNameAvailable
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
 * @throws {Error} from codegen.ts:renderModelFields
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
    addRuntimeBinding(state.bindings, name, fieldName, binding);
  }
  return lines;
};

/**
 * @throws {Error} from codegen.ts:renderModelFields
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const renderModelDefinition = async (
  context: ModelRenderContext,
  name: string,
  model: import('../../runtime/model.types').GraphqlModelDefinition,
): Promise<string> => {
  assertModelNameAvailable(name, context.state);
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
  lines.push(...renderModelFields(context, name));
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/**
 * @throws {Error} from codegen.ts:registerModelQuery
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
  addRuntimeBinding(state.bindings, 'Query', fieldName, {
    resolver: resolverName,
    method: methodName,
  });
};

/**
 * @throws {Error} from codegen.ts:registerModelQuery
 * @throws {UnsupportedTypeScriptVersionError} from resolve-typescript.lib.ts:resolveTypeScript
 */
const registerModelQueries = async (context: ModelRenderContext): Promise<void> => {
  for (const [fieldName, binding] of Object.entries(context.analysis.bindings['Query'] ?? {})) {
    const names = context.methodTypes.get(binding.resolver);
    if (!names) throw new Error(`Missing resolver ${binding.resolver}`);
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
 * @throws {Error} from codegen.ts:registerModelQuery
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
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const inputs = await inspectResolvers(resolvers, options);
  const analysis = analyzeGraphqlModels(inputs);
  const state: AnalysisState = {
    typeCtx: createGraphqlTypeContext(new Set(Object.keys(analysis.models))),
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
  const methodTypes = await registerDirectMethods(inputs, analysis.modelMethods, state, options);
  const modelDefinitions = await renderModels({ methodTypes, analysis, options, state });
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...modelDefinitions,
  ]);
  return {
    schemaSdl,
    objectFields: 'data',
    bindings: state.bindings,
    ...(Object.keys(analysis.models).length
      ? { models: analysis.models, modelFields: analysis.fields }
      : {}),
    enumFields: buildRuntimeEnumFields(state.typeCtx),
    scalarRefs: buildRuntimeScalarRefs(state.typeCtx),
    scalars: buildRuntimeScalars(state.typeCtx),
    unions: buildRuntimeUnions(state.typeCtx),
  };
};
