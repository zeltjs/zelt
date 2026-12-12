import type {
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelValue,
} from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import type { ModelMethod, ModelResolverInput } from './graphql-model-method.lib';
import { readModelMethods } from './graphql-model-method.lib';
import type { ModelOperation } from './graphql-model-operation.lib';
import { notAModelOperation, readModelOperation } from './graphql-model-operation.lib';
import { resolveOwnership } from './graphql-model-ownership.lib';
import { readParent } from './graphql-model-parent.lib';
import type { Read } from './graphql-model-read.lib';
import { customScalarValue } from './graphql-model-value.lib';
import { modelOutputScope } from './graphql-output-alias.lib';
import { readScalarOutput, scalarDiagnostic } from './graphql-output-scalar.lib';

export type { ModelResolverInput } from './graphql-model-method.lib';

export type ModelAnalysis = {
  readonly models: Record<string, GraphqlModelDefinition>;
  readonly fields: Record<string, Record<string, GraphqlModelField>>;
  readonly bindings: Record<string, Record<string, { resolver: string; method: string }>>;
  /** Method names per resolver that are served as model operations; others are direct values. */
  readonly modelMethods: ReadonlyMap<string, ReadonlySet<string>>;
};

type MethodRead = { readonly method: ModelMethod; readonly operation: Read<ModelOperation> };

/** @throws {Error} from graphql-model-analysis.lib.ts:fail */
function fail(reason: string): never {
  throw new Error(reason);
}

// Root operations that do not return a model reference are served as direct values, so they can
// share a class with model operations; field methods only exist on models.
const isRootOperation = (method: ModelMethod): boolean =>
  method.kind === 'query' || method.kind === 'mutation';

/**
 * Inside a class that involves a model, every field method must be a model operation.
 *
 * @throws {Error} from graphql-model-analysis.lib.ts:fail
 */
const modelOperations = (
  { method, operation }: MethodRead,
  reader: ModelTypeReader,
): readonly ModelOperation[] => {
  if (operation.kind === 'ok') return [operation.value];
  if (operation.kind === 'absent' && isRootOperation(method)) return [];
  const reason =
    operation.kind === 'rejected' ? operation.reason : notAModelOperation(method, reader);
  return fail(`${method.resolver}.${method.name}: ${reason}`);
};

const groupByResolver = (
  operations: readonly ModelOperation[],
): ReadonlyMap<string, ReadonlySet<string>> => {
  const grouped = new Map<string, Set<string>>();
  for (const { method } of operations) {
    const names = grouped.get(method.resolver) ?? new Set<string>();
    names.add(method.name);
    grouped.set(method.resolver, names);
  }
  return grouped;
};

const record = <T, U>(entries: ReadonlyMap<string, T>, map: (value: T) => U): Record<string, U> =>
  Object.fromEntries([...entries].map(([key, value]) => [key, map(value)]));

type RegisterScalar = (query: import('typescript').TypeQueryNode) => Promise<string>;

const scalarProperties = (methods: readonly ModelMethod[], reader: ModelTypeReader) => {
  const models = new Set<import('typescript').Type>();
  for (const method of methods) {
    if (method.kind !== 'resolveField' && method.kind !== 'resolveMultiField') continue;
    const parent = readParent(method.declaration, reader);
    if (parent.kind === 'ok') models.add(parent.value.ref.model);
  }
  return [...models].flatMap((model) => {
    const alias = model.aliasSymbol?.declarations?.find(reader.ts.isTypeAliasDeclaration);
    const scope = modelOutputScope(alias?.type, reader.checker, reader.ts);
    return reader.checker.getPropertiesOfType(model).map((symbol) => ({ symbol, scope }));
  });
};

const propertyAnnotation = (symbol: import('typescript').Symbol, { ts }: ModelTypeReader) => {
  const declaration = symbol.valueDeclaration;
  if (!declaration || symbol.name.startsWith('$') || symbol.name === 'id') return undefined;
  return ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)
    ? declaration.type
    : undefined;
};

/**
 * Validates model resolvers against the model types they reference and produces the single
 * representation that both SDL rendering and the runtime manifest consume.
 *
 * @throws {Error} from graphql-model-analysis.lib.ts:fail
 */
export const analyzeGraphqlModels = async (
  inputs: readonly ModelResolverInput[],
  registerScalar: RegisterScalar,
): Promise<ModelAnalysis> => {
  const [first] = inputs;
  if (!first) return { models: {}, fields: {}, bindings: {}, modelMethods: new Map() };
  const resolvers = inputs.map((input) => readModelMethods(input, first));
  const scalarValues = new Map<import('typescript').Symbol, GraphqlModelValue>();
  // The checker erases GqlOutput to its underlying type, even on augmented interfaces.
  const properties = scalarProperties(resolvers.flat(), first);
  for (const { symbol, scope } of properties) {
    const annotation = propertyAnnotation(symbol, first);
    if (!annotation) continue;
    const output = readScalarOutput(
      annotation,
      first.checker.getTypeOfSymbol(symbol),
      first,
      scope,
    );
    if (output.kind === 'absent') continue;
    if (output.kind === 'rejected')
      fail(scalarDiagnostic(annotation, `${symbol.name}: ${output.reason}`));
    const name = await registerScalar(output.value.query);
    scalarValues.set(symbol, customScalarValue(name, output.value.shape));
  }
  const reader: ModelTypeReader = { checker: first.checker, ts: first.ts, scalarValues };
  const classes = resolvers.map((methods) => {
    const reads = methods.map((method) => ({
      method,
      operation: readModelOperation(method, reader),
    }));
    return { reads };
  });
  const modelClasses = classes.filter(({ reads }) =>
    reads.some(({ operation }) => operation.kind !== 'absent'),
  );
  const operations = modelClasses.flatMap(({ reads }) =>
    reads.flatMap((read) => modelOperations(read, reader)),
  );
  const contract = resolveOwnership(operations, reader);
  if (contract.kind === 'rejected') fail(contract.reason);
  const { models, fields } = contract.value;
  return {
    models: record(models, (definition) => definition),
    fields: record(fields, (owned) => record(owned, ({ field }) => field)),
    bindings: record(fields, (owned) => record(owned, ({ binding }) => binding)),
    modelMethods: groupByResolver(operations),
  };
};
