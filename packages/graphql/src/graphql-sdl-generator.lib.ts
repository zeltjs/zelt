import { resolve } from 'node:path';
import {
  getClassDeclarationForProgram,
  getClassMetadata,
  getOrCreateProgram,
} from '@zeltjs/decorator-metadata/inspect';
import { assertName } from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef, resolveGraphqlArgs } from './analyze-gql-args.lib';
import {
  createLegacyScalarLoader,
  resolveLegacyScalarRefFromNode,
} from './graphql-legacy-scalar.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import type { DirectMethodEntry, ModelAnalysis } from './graphql-model-analysis.lib';
import { discoverGraphqlModels, resolveGraphqlModelAnalysis } from './graphql-model-analysis.lib';
import type {
  ModelMethod,
  ModelResolverInput,
  RuntimeResolverMetadata,
} from './graphql-model-method.lib';
import { readModelIdPick } from './graphql-model-pick.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import { toGraphqlTypeName, toPascalCase } from './graphql-name.lib';
import { readOwnEntry } from './graphql-record.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import type { TsOutputReader } from './graphql-ts-name.lib';
import { readDeclaredGraphqlName } from './graphql-ts-name.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';
import { convertTsOutputType, unwrapPromiseTypeNode } from './graphql-ts-output.lib';
import type { GraphqlTypeRegistry } from './graphql-type-registry.lib';
import {
  addFieldToObject,
  buildRegistryEnumFields,
  buildRegistryScalarRefs,
  buildRegistryScalars,
  buildRegistryUnionLiterals,
  buildRegistryUnions,
  claimGraphqlObject,
  claimGraphqlScalar,
  createGraphqlTypeRegistry,
  recordGraphqlEnumField,
  renderGraphqlTypeRef,
  renderRegisteredGraphqlDefinitions,
} from './graphql-type-registry.lib';
import type { GraphqlSchemaAdapter } from './json-schema-to-graphql-args.lib';
import { renderGraphqlArgs } from './json-schema-to-graphql-args.lib';

type TSMethodDeclaration = import('typescript').MethodDeclaration;
type TSType = import('typescript').Type;
type CachedProgram = Awaited<ReturnType<typeof loadResolverProgram>>;

export type GenerateSdlOptions = {
  readonly tsconfig?: string;
  readonly schemaAdapter?: GraphqlSchemaAdapter;
  readonly schemaResolver?: GqlSchemaResolver;
  readonly scalarResolver?: GqlSchemaResolver;
  readonly onWarning?: (warning: string) => void;
};

type RootFields = {
  readonly query: Map<string, string>;
  readonly mutation: Map<string, string>;
};

type RuntimeBindings = Record<
  string,
  Record<string, { readonly resolver: string; readonly method: string }>
>;

type AnalysisState = {
  readonly registry: GraphqlTypeRegistry;
  readonly outputCtx: TsOutputContext;
  readonly roots: RootFields;
  readonly bindings: RuntimeBindings;
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const loadResolverProgram = async (options: GenerateSdlOptions) => {
  const result = await getOrCreateProgram(resolve(options.tsconfig ?? 'tsconfig.json'));
  if (result.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${result.error.message}`);
  }
  return result.value;
};

/** @throws {Error} */
const inspectResolverInProgram = (
  resolver: GraphqlResolverClass,
  cached: CachedProgram,
): ModelResolverInput => {
  const metadata: RuntimeResolverMetadata | undefined = getClassMetadata(resolver);
  if (!metadata) {
    throw new Error(
      `Failed to inspect GraphQL resolver ${resolver.name}: missing decorator metadata`,
    );
  }
  const declResult = getClassDeclarationForProgram(resolver, cached);
  if (declResult.isErr()) {
    throw new Error(
      `Failed to inspect GraphQL resolver ${resolver.name}: ${declResult.error.message}`,
    );
  }
  const classNode = declResult.value.node;
  if (classNode.typeParameters && classNode.typeParameters.length > 0) {
    throw new Error(
      `Generic GraphQL resolver class ${resolver.name} cannot be published in GraphQL SDL`,
    );
  }
  return {
    resolver: resolver.name,
    metadata,
    classNode,
    checker: cached.checker,
    ts: cached.ts,
  };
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

/** @throws {Error} */
const readAwaitedReturn = (
  declaration: TSMethodDeclaration,
  reader: TsOutputReader,
  label: string,
) => {
  const signature = reader.checker.getSignatureFromDeclaration(declaration);
  if (!signature) throw new Error(`Cannot read method signature for ${label}`);
  const raw = reader.checker.getReturnTypeOfSignature(signature);
  const returnType = reader.checker.getAwaitedType(raw) ?? raw;
  const returnNode = unwrapPromiseTypeNode(declaration.type, reader);
  return { returnType, returnNode };
};

/** @throws {Error} */
const registerDirectRootMethod = async (
  entry: DirectMethodEntry,
  kind: 'query' | 'mutation',
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const rootName = kind === 'query' ? 'Query' : 'Mutation';
  const fields = kind === 'query' ? state.roots.query : state.roots.mutation;
  const argsRendered = await renderMethodArgs(
    entry.argsSchemaRef,
    entry.resolverName,
    entry.methodName,
    options,
  );
  const { returnType, returnNode } = readAwaitedReturn(
    entry.declaration,
    state.outputCtx.reader,
    `${entry.resolverName}.${entry.methodName}`,
  );
  const ref = await convertTsOutputType(
    returnType,
    returnNode,
    {
      nameHint: toGraphqlTypeName(`${rootName}_${entry.fieldName}`),
      path: `${rootName}.${entry.fieldName}`,
    },
    state.outputCtx,
  );
  const rendered = `${argsRendered}: ${renderGraphqlTypeRef(ref)}`;
  const existing = fields.get(entry.fieldName);
  if (existing !== undefined && existing !== rendered) {
    throw new Error(`Duplicate GraphQL root field with incompatible type: ${entry.fieldName}`);
  }
  fields.set(entry.fieldName, rendered);
  recordGraphqlEnumField(state.registry, rootName, entry.fieldName, ref.enumMapping);
  addRuntimeBinding(
    state.bindings,
    rootName,
    entry.fieldName,
    entry.resolverName,
    entry.methodName,
  );
};

/** @throws {Error} */
const resolveDirectFieldParent = async (entry: DirectMethodEntry, state: AnalysisState) => {
  const param = entry.declaration.parameters[0];
  if (!param) {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} requires named parent type`,
    );
  }
  const { reader } = state.outputCtx;
  const parentType = reader.checker.getTypeAtLocation(param);
  if (parentType.isUnion()) {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} requires a single named parent object type, not a union`,
    );
  }
  const parentDeclared = readDeclaredGraphqlName(parentType, param.type, reader);
  if (!parentDeclared) {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} requires named parent type`,
    );
  }
  const existingOwner = state.registry.owners.get(parentDeclared.name);
  if (existingOwner && existingOwner.kind !== 'object') {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} cannot attach field '${entry.fieldName}' to ${existingOwner.kind} type ${parentDeclared.name}`,
    );
  }
  await convertTsOutputType(
    parentType,
    param.type,
    {
      nameHint: parentDeclared.name,
      path: `${entry.resolverName}.${entry.methodName}(parent)`,
    },
    state.outputCtx,
  );
  return claimGraphqlObject(
    state.registry,
    parentDeclared.name,
    parentDeclared.identity,
    parentDeclared.label,
  );
};

/** @throws {Error} */
const registerDirectFieldMethod = async (
  entry: DirectMethodEntry,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const argsRendered = await renderMethodArgs(
    entry.argsSchemaRef,
    entry.resolverName,
    entry.methodName,
    options,
  );
  if (argsRendered !== '') {
    throw new Error(
      `args() on @ResolveField() is not supported yet: ${entry.resolverName}.${entry.methodName}`,
    );
  }
  const claimed = await resolveDirectFieldParent(entry, state);
  const { returnType, returnNode } = readAwaitedReturn(
    entry.declaration,
    state.outputCtx.reader,
    `${entry.resolverName}.${entry.methodName}`,
  );
  const ref = await convertTsOutputType(
    returnType,
    returnNode,
    {
      nameHint: `${claimed.name}${toPascalCase(entry.fieldName)}`,
      path: `${claimed.name}.${entry.fieldName}`,
    },
    state.outputCtx,
  );
  addFieldToObject(claimed.fields, claimed.name, entry.fieldName, renderGraphqlTypeRef(ref));
  recordGraphqlEnumField(state.registry, claimed.name, entry.fieldName, ref.enumMapping);
  addRuntimeBinding(
    state.bindings,
    claimed.name,
    entry.fieldName,
    entry.resolverName,
    entry.methodName,
  );
};

/** @throws {Error} */
const assertModelNameAvailable = (name: string, registry: GraphqlTypeRegistry): void => {
  assertName(name);
  const owner = registry.owners.get(name);
  if (owner && owner.kind !== 'model') {
    throw new Error(`Duplicate GraphQL type: ${name}`);
  }
};

/** @throws {Error} */
const renderSingleModelType = (
  name: string,
  model: ModelAnalysis['models'][string],
  analysis: ModelAnalysis,
  state: AnalysisState,
): string => {
  assertModelNameAvailable(name, state.registry);
  const lines = model.properties
    .filter((property) => !property.name.startsWith('$'))
    .map((property) => `  ${property.name}: ${renderGraphqlModelProperty(property)}`);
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
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/** @throws {Error} */
const registerModelQueryMethod = async (
  method: ModelMethod,
  analysis: ModelAnalysis,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<void> => {
  const field = analysis.fields['Query']?.[method.fieldName];
  if (field?.kind !== 'query') {
    throw new Error(`Missing model query ${method.resolver}.${method.name}`);
  }
  if (state.roots.query.has(method.fieldName)) {
    throw new Error(`Duplicate GraphQL root field: ${method.fieldName}`);
  }
  const argsRef = extractGraphqlArgsRef(
    method.declaration,
    method.declaration.getSourceFile(),
    state.outputCtx.reader.ts,
  );
  const argsRendered = await renderMethodArgs(argsRef, method.resolver, method.name, options);
  state.roots.query.set(
    method.fieldName,
    `${argsRendered}: ${renderGraphqlModelResult(field.target, field.shape)}`,
  );
  addRuntimeBinding(state.bindings, 'Query', method.fieldName, method.resolver, method.name);
};

/** @throws {Error} */
const renderModelDefinitions = async (
  analysis: ModelAnalysis,
  state: AnalysisState,
  options: GenerateSdlOptions,
): Promise<readonly string[]> => {
  const definitions = Object.entries(analysis.models).map(([name, model]) =>
    renderSingleModelType(name, model, analysis, state),
  );
  for (const method of analysis.modelQueryMethods) {
    await registerModelQueryMethod(method, analysis, state, options);
  }
  return definitions;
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

const createAnalysisState = (
  cached: CachedProgram,
  modelNameByType: ReadonlyMap<TSType, string>,
  options: GenerateSdlOptions,
): AnalysisState => {
  const registry = createGraphqlTypeRegistry(new Set(modelNameByType.values()), options.onWarning);
  const loadLegacyScalar = createLegacyScalarLoader(options);
  const modelReader = { checker: cached.checker, ts: cached.ts };
  const reader: TsOutputReader = {
    checker: cached.checker,
    program: cached.program,
    ts: cached.ts,
    readModelName: (type) => {
      const pick = readModelIdPick(type, modelReader);
      return pick.kind === 'ok' ? modelNameByType.get(pick.value) : undefined;
    },
  };
  const outputCtx: TsOutputContext = {
    reader,
    registry,
    resolveCustomScalar: async (_type, typeNode) => {
      const ref = resolveLegacyScalarRefFromNode(typeNode, cached.checker, cached.ts);
      if (!ref) return undefined;
      const loaded = await loadLegacyScalar(ref);
      return claimGraphqlScalar(registry, loaded.name, { ref: loaded.ref, scalar: loaded.scalar });
    },
  };
  return {
    registry,
    outputCtx,
    roots: { query: new Map(), mutation: new Map() },
    bindings: {},
  };
};

const assembleGeneratedRuntime = (
  schemaSdl: string,
  state: AnalysisState,
  analysis: ModelAnalysis,
): GeneratedGraphqlRuntime => {
  const unionLiterals = buildRegistryUnionLiterals(state.registry);
  return {
    schemaSdl,
    bindings: state.bindings,
    ...(Object.keys(analysis.models).length > 0
      ? { models: analysis.models, modelFields: analysis.fields }
      : {}),
    enumFields: buildRegistryEnumFields(state.registry),
    scalarRefs: buildRegistryScalarRefs(state.registry),
    scalars: buildRegistryScalars(state.registry),
    unions: buildRegistryUnions(state.registry),
    ...(Object.keys(unionLiterals).length > 0 ? { unionLiterals } : {}),
  };
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<{ readonly schemaSdl: string; readonly runtime: GeneratedGraphqlRuntime }> => {
  const cached = await loadResolverProgram(options);
  const inputs = resolvers.map((resolver) => inspectResolverInProgram(resolver, cached));
  const discovery = discoverGraphqlModels(inputs);
  const state = createAnalysisState(cached, discovery.modelNameByType, options);
  const analysis = await resolveGraphqlModelAnalysis(discovery, state.outputCtx);

  for (const entry of discovery.directMethods) {
    if (entry.kind === 'query' || entry.kind === 'mutation') {
      await registerDirectRootMethod(entry, entry.kind, state, options);
    }
  }
  const modelDefinitions = await renderModelDefinitions(analysis, state, options);
  for (const entry of discovery.directMethods) {
    if (entry.kind === 'resolveField') {
      await registerDirectFieldMethod(entry, state, options);
    }
  }

  const schemaSdl = buildSdl(state.roots, [
    ...renderRegisteredGraphqlDefinitions(state.registry),
    ...modelDefinitions,
  ]);
  return { schemaSdl, runtime: assembleGeneratedRuntime(schemaSdl, state, analysis) };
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
