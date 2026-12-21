import { assertName } from 'graphql';
import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import { indexGqlScalars } from '../../authoring/scalar/main';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from '../../runtime/model.types';
import type { GeneratedGraphqlRuntime } from '../../runtime/prebuilt/manifest.types';
import { readOperationSchema, validateRootBindings } from '../../runtime/root-operations/main';
import type { GraphqlOutputValue } from '../../runtime/value/main';
import { renderOutputValue } from '../../runtime/value/main';
import { addRuntimeBinding } from '../bindings/main';
import { renderGraphqlArgs } from './arguments/codegen';
import { hasGraphqlArgsCall, resolveGraphqlArgs } from './arguments/main';
import { bindTypeChecks, getMethodTypeNames, inspectResolvers } from './inspection/main';
import type { MethodTypeNames } from './inspection/method.types';
import { hasOnlyOptionalParameters } from './inspection/parameters/main';
import type { ModelAnalysis } from './model/codegen';
import { analyzeGraphqlModels } from './model/codegen';
import type { GenerateSdlOptions } from './options.types';
import {
  convertOutput,
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
  resolveOutputField,
} from './output/codegen';
import { readOutput } from './output/main';
import type { GraphqlOutput } from './output/output.types';
import type { ModelMethod, ResolverInput, RootMethod } from './resolver.types';

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

const fallbackTypeName = (fieldName: string): string =>
  `${fieldName.slice(0, 1).toUpperCase()}${fieldName.slice(1)}Payload`;

/** @throws {Error} */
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

type AnalysisState = {
  readonly typeCtx: ReturnType<typeof createGraphqlTypeContext>;
  readonly roots: RootFields;
  readonly bindings: GeneratedGraphqlRuntime['bindings'];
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
  method: RootMethod,
  state: AnalysisState,
  input: ResolverInput,
  options: GenerateSdlOptions,
): Promise<void> => {
  const { resolver: resolverName, kind, fieldName } = method;
  if (!hasOnlyOptionalParameters(method, 0))
    throw new Error(
      `${resolverName}.${method.name}: ${kind} parameters require defaults; use args(schema) for GraphQL arguments`,
    );
  const names = getMethodTypeNames(method, input, state.typeCtx.outputTypes);
  const argsRendered = await renderMethodArgs(names, resolverName, method.name, options);
  const root = kind === 'query' ? 'Query' : 'Mutation';
  addRootField(state.roots[kind], root, fieldName, names.returnType, argsRendered, state.typeCtx);
  addRuntimeBinding(state.bindings, root, fieldName, method.invocation);
};

const isNamedObjectOutput = (output: GraphqlOutput): boolean =>
  !output.nullable &&
  !output.undefinable &&
  output.type.kind === 'object' &&
  output.type.name !== undefined;

/** @throws {Error} */
const readParentOutput = (
  method: ModelMethod,
  input: ResolverInput,
  state: AnalysisState,
): GraphqlOutput => {
  const [firstParam] = method.signature.getParameters();
  const parentType = firstParam ? input.checker.getTypeOfSymbol(firstParam) : undefined;
  const output = parentType ? readOutput(parentType, input, state.typeCtx.outputTypes) : undefined;
  if (output?.kind !== 'ok' || !isNamedObjectOutput(output.value)) {
    throw new Error(`@ResolveField() ${method.resolver}.${method.name} requires named parent type`);
  }
  return output.value;
};

/** @throws {Error} */
const resolveParentObject = (
  method: ModelMethod,
  input: ResolverInput,
  state: AnalysisState,
): { readonly name: string; readonly fields: Map<string, GraphqlOutputValue> } => {
  const ref = convertOutput(readParentOutput(method, input, state), state.typeCtx, undefined);
  const name = ref.value.type.kind === 'object' ? ref.value.type.name : undefined;
  const definition = name ? state.typeCtx.definitions.get(name) : undefined;
  if (!name || definition?.kind !== 'object') {
    throw new Error(`@ResolveField() ${method.resolver}.${method.name} requires named parent type`);
  }
  return { name, fields: definition.fields };
};

/** @throws {Error} */
const registerFieldMethod = (
  method: ModelMethod,
  state: AnalysisState,
  input: ResolverInput,
): void => {
  if (method.hasArgs) {
    throw new Error(
      `args() on @ResolveField() is not supported yet: ${method.resolver}.${method.name}`,
    );
  }
  const { name: parentName, fields } = resolveParentObject(method, input, state);
  const names = getMethodTypeNames(method, input, state.typeCtx.outputTypes);
  const ref = resolveOutputField(
    state.typeCtx,
    parentName,
    method.fieldName,
    names.returnType,
    parentName + fallbackTypeName(method.fieldName),
  );
  if (fields.has(method.fieldName)) {
    throw new Error(`Duplicate GraphQL field: ${parentName}.${method.fieldName}`);
  }
  fields.set(method.fieldName, ref.value);
  addRuntimeBinding(state.bindings, parentName, method.fieldName, method.invocation);
};

/** @throws {Error} */
const assertModelNameAvailable = (name: string, state: AnalysisState): void => {
  assertName(name);
  if (state.typeCtx.definitions.has(name)) {
    throw new Error(`GraphQL type name conflict: ${name}`);
  }
};

/** @throws {Error} */
const renderModelFields = (
  analysis: ModelAnalysis,
  state: AnalysisState,
  name: string,
): string[] => {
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

/** @throws {Error} */
const renderModelDefinition = (
  analysis: ModelAnalysis,
  state: AnalysisState,
  name: string,
  model: import('../../runtime/model.types').GraphqlModelDefinition,
): string => {
  assertModelNameAvailable(name, state);
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
  lines.push(...renderModelFields(analysis, state, name));
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/** @throws {Error} */
const findModelQueryNames = (
  binding: { readonly resolver: string; readonly method: string },
  inputsByName: ReadonlyMap<string, ResolverInput>,
  state: AnalysisState,
): MethodTypeNames | undefined => {
  const input = inputsByName.get(binding.resolver);
  const rootMethod = input?.roots.find((method) => method.name === binding.method);
  return input && rootMethod
    ? getMethodTypeNames(rootMethod, input, state.typeCtx.outputTypes)
    : undefined;
};

/** @throws {Error} */
const registerModelQuery = async (
  fieldName: string,
  binding: { readonly resolver: string; readonly method: string },
  inputsByName: ReadonlyMap<string, ResolverInput>,
  analysis: ModelAnalysis,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const field = analysis.fields['Query']?.[fieldName];
  if (field?.kind !== 'query')
    throw new Error(`Missing model query ${binding.resolver}.${binding.method}`);
  if (state.roots.query.has(fieldName))
    throw new Error(`Duplicate GraphQL root field: ${fieldName}`);
  const names = findModelQueryNames(binding, inputsByName, state);
  const args = await renderMethodArgs(names, binding.resolver, binding.method, options);
  state.roots.query.set(
    fieldName,
    `${args}: ${renderGraphqlModelResult(field.target, field.shape)}`,
  );
  addRuntimeBinding(state.bindings, 'Query', fieldName, binding);
};

/** @throws {Error} */
const registerModelQueries = async (
  inputs: readonly ResolverInput[],
  analysis: ModelAnalysis,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const inputsByName = new Map(inputs.map((input) => [input.resolver, input]));
  for (const [fieldName, binding] of Object.entries(analysis.bindings['Query'] ?? {})) {
    await registerModelQuery(fieldName, binding, inputsByName, analysis, state, options);
  }
};

/** @throws {Error} */
const registerUnclaimedRoots = async (
  input: ResolverInput,
  claimed: ReadonlySet<string>,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  for (const method of input.roots) {
    if (!claimed.has(method.name)) await registerRootMethod(method, state, input, options);
  }
};

/** @throws {Error} */
const registerUnclaimedFields = (
  input: ResolverInput,
  claimed: ReadonlySet<string>,
  state: AnalysisState,
): void => {
  for (const method of input.modelMethods) {
    if (!claimed.has(method.name) && method.kind === 'resolveField') {
      registerFieldMethod(method, state, input);
    }
  }
};

/** @throws {Error} */
const registerUnclaimedOperations = async (
  inputs: readonly ResolverInput[],
  analysis: ModelAnalysis,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const empty: ReadonlySet<string> = new Set();
  for (const input of inputs) {
    await registerUnclaimedRoots(
      input,
      analysis.modelMethods.get(input.resolver) ?? empty,
      state,
      options,
    );
  }
  for (const input of inputs) {
    registerUnclaimedFields(input, analysis.modelMethods.get(input.resolver) ?? empty, state);
  }
};

const collectEnums = (typeCtx: ReturnType<typeof createGraphqlTypeContext>) =>
  Object.fromEntries(
    [...typeCtx.definitions].flatMap(([name, definition]) =>
      definition.kind === 'enum' ? [[name, definition.values] as const] : [],
    ),
  );

const collectScalars = (
  scalars: ReturnType<typeof indexGqlScalars>,
  typeCtx: ReturnType<typeof createGraphqlTypeContext>,
) =>
  Object.fromEntries(
    [...scalars].filter(([name]) => typeCtx.definitions.get(name)?.kind === 'scalar'),
  );

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const inputs = await inspectResolvers(resolvers, options);
  const modelInputs = inputs.map((input) => ({
    ...input,
    hasArgs: (method: import('typescript').MethodDeclaration) =>
      hasGraphqlArgsCall(method, method.getSourceFile(), input.ts),
  }));
  const analysis = analyzeGraphqlModels(modelInputs);
  const scalars = indexGqlScalars(options.scalars ?? []);
  const typeCtx = createGraphqlTypeContext(new Set(scalars.keys()));
  const state: AnalysisState = {
    typeCtx,
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
  await registerUnclaimedOperations(inputs, analysis, state, options);
  const modelDefinitions = Object.entries(analysis.models).map(([name, model]) =>
    renderModelDefinition(analysis, state, name, model),
  );
  await registerModelQueries(inputs, analysis, state, options);
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...modelDefinitions,
  ]);
  const typeChecks = bindTypeChecks(inputs, typeCtx.unionMembers);
  const schema = readOperationSchema(schemaSdl);
  validateRootBindings(schema, state);
  return {
    schemaSdl,
    objectFields: 'data',
    bindings: state.bindings,
    ...(Object.keys(analysis.models).length
      ? { models: analysis.models, modelFields: analysis.fields }
      : {}),
    enums: collectEnums(typeCtx),
    scalars: collectScalars(scalars, typeCtx),
    typeChecks,
  };
};
