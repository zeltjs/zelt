import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import { indexGqlScalars } from '../../authoring/scalar/main';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderOutputValue,
} from '../../runtime/model.types';
import type { GeneratedGraphqlRuntime } from '../../runtime/prebuilt/manifest.types';
import { addRuntimeBinding } from '../bindings/main';
import { renderGraphqlArgs } from './arguments/codegen';
import { resolveGraphqlArgs } from './arguments/main';
import { bindTypeChecks, inspectResolvers, readMethodTypes } from './inspection/main';
import type { MethodTypeNames } from './inspection/method.types';
import type { ModelAnalysis } from './model/codegen';
import { analyzeGraphqlModels } from './model/codegen';

import type { ModelMethod, ModelResolverInput } from './model/resolver.types';
import type { GenerateSdlOptions } from './options.types';
import {
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
  resolveOutputField,
} from './output/codegen';
import type { GraphqlOutput } from './output/output.types';

type MethodTypes = ReadonlyMap<string, MethodTypeNames>;

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

type RuntimeBindings = Record<
  string,
  Record<string, { readonly resolver: string; readonly method: string }>
>;

type RuntimeEnumFields = Record<string, Record<string, Readonly<Record<string, string>>>>;

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

/**
 * @throws {Error} from codegen.ts:addRootField
 */
const addRootField = (
  fields: Map<string, string>,
  owner: string,
  fieldName: string,
  type: GraphqlOutput,
  argsRendered: string,
  ctx: ReturnType<typeof createGraphqlTypeContext>,
): void => {
  const ref = resolveOutputField(ctx, owner, fieldName, type, owner + fallbackTypeName(fieldName));
  const rendered = `${argsRendered}: ${renderOutputValue(ref.value)}`;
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

type AnalysisState = {
  readonly typeCtx: ReturnType<typeof createGraphqlTypeContext>;
  readonly roots: RootFields;
  readonly bindings: RuntimeBindings;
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

/** @throws {Error} */
const registerRootMethod = async (
  method: ModelMethod,
  state: AnalysisState,
  methodTypeNames: ReadonlyMap<string, MethodTypeNames>,
  options: GenerateSdlOptions,
): Promise<void> => {
  const { resolver: resolverName, kind, fieldName } = method;
  if (kind === 'relation' || kind === 'resolveMultiField')
    throw new Error(`Unexpected model operation: ${resolverName}.${method.name}`);
  const names = methodTypeNames.get(method.name);
  if (!names?.returnType) throw new Error(`Missing output type: ${resolverName}.${method.name}`);
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  const root = kind === 'query' ? 'Query' : 'Mutation';
  addRootField(state.roots[kind], root, fieldName, names.returnType, argsRendered, state.typeCtx);
  addRuntimeBinding(state.bindings, root, fieldName, {
    resolver: resolverName,
    method: method.name,
  });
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
    const names = readMethodTypes(
      input,
      modelMethodsByResolver.get(input.resolver),
      state.typeCtx.outputTypes,
    );
    methodTypes.set(input.resolver, names);
    const modelMethods = modelMethodsByResolver.get(input.resolver);
    for (const method of input.methods) {
      if (modelMethods?.has(method.name)) continue;
      await registerRootMethod(method, state, names, options);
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
 * @throws {Error} from codegen.ts:renderModelFields
 */
const renderModelFields = (context: ModelRenderContext, name: string): string[] => {
  const { analysis, state } = context;
  const lines: string[] = [];
  for (const [fieldName, field] of Object.entries(analysis.fields[name] ?? {})) {
    const binding = analysis.bindings[name]?.[fieldName];
    if (!binding) throw new Error(`Missing binding ${name}.${fieldName}`);
    if (field.kind === 'computed') {
      lines.push(`  ${fieldName}: ${renderOutputValue(field.value)}`);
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
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => {
      return `  ${property.name}: ${renderGraphqlModelProperty(property)}`;
    });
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
  await registerModelQueries(context);
  return definitions;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const inputs = await inspectResolvers(resolvers, options);
  const scalars = indexGqlScalars(options.scalars ?? []);
  const typeCtx = createGraphqlTypeContext(new Set(scalars.keys()));
  const analysis = analyzeGraphqlModels(inputs, typeCtx);
  const state: AnalysisState = {
    typeCtx,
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
    bindings: state.bindings,
    ...(Object.keys(analysis.models).length
      ? { models: analysis.models, modelFields: analysis.fields }
      : {}),
    enumFields: buildRuntimeEnumFields(state.typeCtx),
    scalars: Object.fromEntries(
      [...scalars].filter(([name]) => state.typeCtx.definitions.get(name)?.kind === 'scalar'),
    ),
    typeChecks: bindTypeChecks(inputs, typeCtx.outputTypes, typeCtx.unionMembers),
  };
};
