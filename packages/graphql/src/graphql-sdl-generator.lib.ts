import { resolve } from 'node:path';
import {
  getClassDeclarationForProgram,
  getClassMetadata,
  getOrCreateProgram,
} from '@zeltjs/decorator-metadata/inspect';
import { assertName } from 'graphql';
import type { GqlSchemaResolver, GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { resolveGraphqlArgs } from './analyze-gql-args.lib';
import {
  createLegacyScalarLoader,
  resolveLegacyScalarRefFromNode,
} from './graphql-legacy-scalar.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import type { DirectMethodEntry, ModelAnalysis } from './graphql-model-analysis.lib';
import { discoverGraphqlModels, resolveGraphqlModelAnalysis } from './graphql-model-analysis.lib';
import type { ModelResolverInput, RuntimeResolverMetadata } from './graphql-model-method.lib';
import { readFirstParameterType, readMethodReturnType } from './graphql-model-method.lib';
import { readModelIdPick } from './graphql-model-pick.lib';
import {
  renderGraphqlModelProperty,
  renderGraphqlModelResult,
  renderGraphqlModelValue,
} from './graphql-model-shape.lib';
import { toGraphqlTypeName, toPascalCase } from './graphql-name.lib';
import { readOwnEntry } from './graphql-record.lib';
import type { GeneratedGraphqlBinding, GeneratedGraphqlRuntime } from './graphql-runtime.lib';
import type { TsOutputReader } from './graphql-ts-name.lib';
import { readDeclaredGraphqlName } from './graphql-ts-name.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';
import { convertTsOutputType } from './graphql-ts-output.lib';
import { matchingOutputTypeNode, unwrapPromiseTypeNode } from './graphql-ts-output-node.lib';
import type { GraphqlTypeRef, GraphqlTypeRegistry } from './graphql-type-registry.lib';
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

type RuntimeBindings = GeneratedGraphqlRuntime['bindings'];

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
  next: GeneratedGraphqlBinding,
): void => {
  const typeBindings = readOwnEntry(bindings, typeName) ?? {};
  const existing = readOwnEntry(typeBindings, fieldName);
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

const readAwaitedReturn = (entry: DirectMethodEntry, reader: TsOutputReader) => {
  const returnType = readMethodReturnType(entry, reader);
  const node = unwrapPromiseTypeNode(entry.declaration.type, reader);
  return { returnType, returnNode: matchingOutputTypeNode(node, returnType, reader) };
};

/** @throws {Error} */
const addDirectBinding = (
  state: AnalysisState,
  parent: string,
  entry: DirectMethodEntry,
  ref: GraphqlTypeRef,
): void => {
  const name = ref.type.replaceAll(/[[\]!]/g, '');
  const model = state.registry.owners.get(name)?.kind === 'model';
  addRuntimeBinding(state.bindings, parent, entry.fieldName, {
    resolver: entry.resolverName,
    method: entry.methodName,
    ...(model && { modelOutputType: renderGraphqlTypeRef(ref) }),
  });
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
  const { returnType, returnNode } = readAwaitedReturn(entry, state.outputCtx.reader);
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
  addDirectBinding(state, rootName, entry, ref);
};

/** @throws {Error} */
const resolveDirectFieldParent = async (entry: DirectMethodEntry, state: AnalysisState) => {
  const { reader } = state.outputCtx;
  const parentType = readFirstParameterType(entry, reader);
  if (!parentType) {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} requires named parent type`,
    );
  }
  if (parentType.isUnion()) {
    throw new Error(
      `@ResolveField() ${entry.resolverName}.${entry.methodName} requires a single named parent object type, not a union`,
    );
  }
  const paramNode = matchingOutputTypeNode(
    entry.declaration.parameters[0]?.type,
    parentType,
    reader,
  );
  const parentDeclared = readDeclaredGraphqlName(parentType, paramNode, reader);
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
    paramNode,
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
  const { returnType, returnNode } = readAwaitedReturn(entry, state.outputCtx.reader);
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
  addDirectBinding(state, claimed.name, entry, ref);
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
    addRuntimeBinding(state.bindings, name, fieldName, binding);
  }
  return `type ${name} {\n${lines.join('\n')}\n}`;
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

/** @throws {Error} */
const assertStrictNullChecks = (program: import('typescript').Program): void => {
  const compilerOptions = program.getCompilerOptions();
  if (!(compilerOptions.strictNullChecks ?? compilerOptions.strict)) {
    throw new Error(
      'Code-first GraphQL SDL generation requires strictNullChecks: true because TypeScript otherwise erases null | undefined from output types',
    );
  }
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const analyzeResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions = {},
): Promise<{ readonly schemaSdl: string; readonly runtime: GeneratedGraphqlRuntime }> => {
  const cached = await loadResolverProgram(options);
  assertStrictNullChecks(cached.program);
  const inputs = resolvers.map((resolver) => inspectResolverInProgram(resolver, cached));
  const discovery = discoverGraphqlModels(inputs);
  const state = createAnalysisState(cached, discovery.modelNameByType, options);
  const analysis = await resolveGraphqlModelAnalysis(discovery, state.outputCtx);

  for (const entry of discovery.directMethods) {
    if (entry.kind === 'query' || entry.kind === 'mutation') {
      await registerDirectRootMethod(entry, entry.kind, state, options);
    }
  }
  const modelDefinitions = Object.entries(analysis.models).map(([name, model]) =>
    renderSingleModelType(name, model, analysis, state),
  );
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
