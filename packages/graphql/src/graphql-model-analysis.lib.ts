import type { GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef } from './analyze-gql-args.lib';
import type { GraphqlModelDefinition, GraphqlModelField } from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { collectModelReferencesInType } from './graphql-model-discovery.lib';
import type { ModelMethod, ModelResolverInput } from './graphql-model-method.lib';
import { readModelMethods } from './graphql-model-method.lib';
import type { ModelOperation } from './graphql-model-operation.lib';
import { readMethodReturnType, readModelOperation } from './graphql-model-operation.lib';
import type { CollectedModel, DiscoveredModelRef } from './graphql-model-ownership.lib';
import { collectModels, resolveOwnership } from './graphql-model-ownership.lib';
import { isValidGraphqlFieldName } from './graphql-name.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';

export type { ModelResolverInput } from './graphql-model-method.lib';

type Type = import('typescript').Type;
type TSMethodDeclaration = import('typescript').MethodDeclaration;

export type DirectOperationKind = 'query' | 'mutation' | 'resolveField';

export type DirectMethodEntry = {
  readonly resolverName: string;
  readonly methodName: string;
  readonly fieldName: string;
  readonly kind: DirectOperationKind;
  readonly declaration: TSMethodDeclaration;
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
};

export type ModelDiscovery = {
  readonly operations: readonly ModelOperation[];
  readonly models: ReadonlyMap<Type, CollectedModel>;
  readonly modelNameByType: ReadonlyMap<Type, string>;
  readonly directMethods: readonly DirectMethodEntry[];
  readonly reader: ModelTypeReader | undefined;
};

export type ModelAnalysis = {
  readonly models: Record<string, GraphqlModelDefinition>;
  readonly fields: Record<string, Record<string, GraphqlModelField>>;
  readonly bindings: Record<string, Record<string, { resolver: string; method: string }>>;
  readonly modelQueryMethods: readonly ModelMethod[];
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
function fail(reason: string): never {
  throw new Error(reason);
}

const record = <T, U>(entries: ReadonlyMap<string, T>, map: (value: T) => U): Record<string, U> =>
  Object.fromEntries([...entries].map(([key, value]) => [key, map(value)]));

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const collectRefsFromType = (
  type: Type,
  origin: ModelMethod,
  reader: ModelTypeReader,
  refs: DiscoveredModelRef[],
): void => {
  const found = collectModelReferencesInType(type, reader);
  if (found.kind === 'rejected') fail(`${origin.resolver}.${origin.name}: ${found.reason}`);
  for (const model of found.value) refs.push({ model, origin });
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const collectProviderPropertyRefs = (
  operation: Extract<ModelOperation, { kind: 'provider' }>,
  reader: ModelTypeReader,
  refs: DiscoveredModelRef[],
): void => {
  const modelType = operation.parent.ref.model;
  for (const key of operation.supplies) {
    if (key.startsWith('$')) continue;
    const symbol = reader.checker.getPropertyOfType(modelType, key);
    if (!symbol) continue;
    collectRefsFromType(reader.checker.getTypeOfSymbol(symbol), operation.method, reader, refs);
  }
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const collectOperationRefs = (
  operation: ModelOperation,
  reader: ModelTypeReader,
  refs: DiscoveredModelRef[],
): void => {
  if (operation.kind === 'query') {
    refs.push({ model: operation.reference.model, origin: operation.method });
    return;
  }
  if (operation.kind === 'relation') {
    refs.push({ model: operation.parent.ref.model, origin: operation.method });
    refs.push({ model: operation.target, origin: operation.method });
    return;
  }
  refs.push({ model: operation.parent.ref.model, origin: operation.method });
  if (operation.kind === 'provider') {
    collectProviderPropertyRefs(operation, reader, refs);
    return;
  }
  collectRefsFromType(operation.declaredType, operation.method, reader, refs);
  collectRefsFromType(operation.resultType, operation.method, reader, refs);
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const assertDirectKind = (method: ModelMethod): DirectOperationKind => {
  if (method.kind === 'query' || method.kind === 'mutation' || method.kind === 'resolveField') {
    return method.kind;
  }
  return fail(`Unexpected model operation: ${method.resolver}.${method.name}`);
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const buildDirectEntry = (method: ModelMethod, reader: ModelTypeReader): DirectMethodEntry => {
  const kind = assertDirectKind(method);
  if (method.declaration.typeParameters && method.declaration.typeParameters.length > 0) {
    fail(
      `Generic GraphQL resolver method ${method.resolver}.${method.name} cannot be published in GraphQL SDL`,
    );
  }
  if (!isValidGraphqlFieldName(method.fieldName)) {
    fail(`Invalid GraphQL field name: ${method.resolver}.${method.fieldName}`);
  }
  return {
    resolverName: method.resolver,
    methodName: method.name,
    fieldName: method.fieldName,
    kind,
    declaration: method.declaration,
    argsSchemaRef: extractGraphqlArgsRef(
      method.declaration,
      method.declaration.getSourceFile(),
      reader.ts,
    ),
  };
};

type DiscoveryAccumulator = {
  readonly operations: ModelOperation[];
  readonly directMethods: DirectMethodEntry[];
  readonly discoveredRefs: DiscoveredModelRef[];
};

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
const processDiscoveredMethod = (
  method: ModelMethod,
  reader: ModelTypeReader,
  acc: DiscoveryAccumulator,
): void => {
  const op = readModelOperation(method, reader);
  if (op.kind === 'rejected') fail(`${method.resolver}.${method.name}: ${op.reason}`);
  if (op.kind === 'ok') {
    acc.operations.push(op.value);
    collectOperationRefs(op.value, reader, acc.discoveredRefs);
    return;
  }
  acc.directMethods.push(buildDirectEntry(method, reader));
  const returned = readMethodReturnType(method, reader);
  if (returned.kind === 'ok')
    collectRefsFromType(returned.value, method, reader, acc.discoveredRefs);
};

/**
 * Discovers all models referenced anywhere across resolvers (by `@ResolveMultiField`,
 * `@Relation`, Model `@ResolveField`, or any `Pick<Model, 'id'>` in `@Query`/`@Mutation`/
 * `@ResolveField` return types) and separates direct operations from model operations.
 *
 * @throws {Error} from graphql-model-analysis.lib.ts:fail
 * @throws {Error} from graphql-model-method.lib.ts:readModelMethods
 */
export const discoverGraphqlModels = (inputs: readonly ModelResolverInput[]): ModelDiscovery => {
  const acc: DiscoveryAccumulator = { operations: [], directMethods: [], discoveredRefs: [] };
  let firstReader: ModelTypeReader | undefined;

  for (const input of inputs) {
    const reader: ModelTypeReader = { checker: input.checker, ts: input.ts };
    firstReader ??= reader;
    for (const method of readModelMethods(input, reader)) {
      processDiscoveredMethod(method, reader, acc);
    }
  }

  if (!firstReader) {
    return {
      operations: acc.operations,
      models: new Map(),
      modelNameByType: new Map(),
      directMethods: acc.directMethods,
      reader: undefined,
    };
  }
  const collected = collectModels(acc.discoveredRefs, firstReader);
  if (collected.kind === 'rejected') fail(collected.reason);
  return {
    operations: acc.operations,
    models: collected.value.models,
    modelNameByType: collected.value.nameByType,
    directMethods: acc.directMethods,
    reader: firstReader,
  };
};

/**
 * Validates model ownership, dependencies, completeness, and converts model property/computed
 * types through the unified TypeScript output engine.
 *
 * @throws {Error} from graphql-model-analysis.lib.ts:fail
 * @throws {Error} from graphql-model-ownership.lib.ts:resolveOwnership
 */
export const resolveGraphqlModelAnalysis = async (
  discovery: ModelDiscovery,
  outputCtx: TsOutputContext,
): Promise<ModelAnalysis> => {
  if (!discovery.reader || discovery.models.size === 0) {
    return { models: {}, fields: {}, bindings: {}, modelQueryMethods: [] };
  }
  const contract = await resolveOwnership(
    discovery.operations,
    discovery.models,
    discovery.reader,
    outputCtx,
  );
  if (contract.kind === 'rejected') fail(contract.reason);
  const { models, fields } = contract.value;
  return {
    models: record(models, (definition) => definition),
    fields: record(fields, (owned) => record(owned, ({ field }) => field)),
    bindings: record(fields, (owned) => record(owned, ({ binding }) => binding)),
    modelQueryMethods: discovery.operations.flatMap((op) =>
      op.kind === 'query' ? [op.method] : [],
    ),
  };
};
