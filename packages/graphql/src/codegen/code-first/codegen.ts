import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import { indexGqlScalars } from '../../authoring/scalar/main';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderOutputValue,
} from '../../runtime/model.types';
import type { ValidatedModel } from '../../runtime/model-contract/main';
import type { GeneratedGraphqlRuntime } from '../../runtime/prebuilt/manifest.types';
import { validateReferenceTypes } from '../../runtime/references/main';
import { readOperationSchema, validateRootBindings } from '../../runtime/root-operations/main';
import { addRuntimeBinding } from '../bindings/main';
import { renderGraphqlArgs } from './arguments/codegen';
import { resolveGraphqlArgs } from './arguments/main';
import { bindTypeChecks, getMethodTypeNames, inspectResolvers } from './inspection/main';
import type { MethodTypeNames } from './inspection/method.types';
import { hasOnlyOptionalParameters } from './inspection/parameters/main';
import { analyzeGraphqlModels } from './model/codegen';
import type { GenerateSdlOptions } from './options.types';
import {
  createGraphqlTypeContext,
  renderGraphqlDefinitions,
  resolveOutputField,
} from './output/codegen';
import type { GraphqlOutput } from './output/output.types';
import type { ResolverInput, RootMethod } from './resolver.types';

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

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
  names: MethodTypeNames,
  resolverName: string,
  methodName: string,
  options: GenerateSdlOptions,
): Promise<string> => {
  const ref = names.argsSchemaRef;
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

const renderModelDefinition = (name: string, model: ValidatedModel): string => {
  const lines = model.properties
    .filter((property) => property.visibility === 'public')
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
  for (const [fieldName, source] of model.sources) {
    if (source.kind !== 'relation') continue;
    const { target, shape } = source.relation;
    lines.push(`  ${fieldName}: ${renderGraphqlModelResult(target, shape)}`);
  }
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const generateGraphqlRuntimeForResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<GeneratedGraphqlRuntime> => {
  const inputs = await inspectResolvers(resolvers, options);
  const scalars = indexGqlScalars(options.scalars ?? []);
  const typeCtx = createGraphqlTypeContext(new Set(scalars.keys()));
  const state: AnalysisState = {
    typeCtx,
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
  for (const input of inputs) {
    for (const method of input.roots) await registerRootMethod(method, state, input, options);
  }
  const graph = analyzeGraphqlModels(inputs, typeCtx);
  const schemaSdl = buildSdl(state.roots, [
    ...renderGraphqlDefinitions(state.typeCtx),
    ...Object.entries(graph.models).map(([name, model]) => renderModelDefinition(name, model)),
  ]);
  const typeChecks = bindTypeChecks(inputs, typeCtx.unionMembers);
  const schema = readOperationSchema(schemaSdl);
  validateRootBindings(schema, state);
  const referenceTypes = Object.fromEntries(typeCtx.referenceTypes);
  validateReferenceTypes(schema, graph, referenceTypes);
  return {
    schemaSdl,
    objectFields: 'data',
    bindings: state.bindings,
    ...(Object.keys(graph.models).length
      ? {
          models: graph.models,
          modelFields: graph.modelFields,
          referenceTypes,
        }
      : {}),
    enums: Object.fromEntries(
      [...typeCtx.definitions].flatMap(([name, definition]) =>
        definition.kind === 'enum' ? [[name, definition.values] as const] : [],
      ),
    ),
    scalars: Object.fromEntries(
      [...scalars].filter(([name]) => state.typeCtx.definitions.get(name)?.kind === 'scalar'),
    ),
    typeChecks,
  };
};
