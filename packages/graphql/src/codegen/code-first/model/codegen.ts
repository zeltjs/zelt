import type {
  GraphqlModelBinding,
  GraphqlModelFields,
  GraphqlModels,
} from '../../../runtime/model.types';
import type { ValidatedModelGraph } from '../../../runtime/model-contract/main';
import { validateModelGraph } from '../../../runtime/model-contract/main';
import { readModelDefinition } from './declaration/main';
import type { ModelOperation } from './operation/main';
import { readModelOperation } from './operation/main';
import { resolveOwnership } from './ownership.lib';
import type { ModelResolverInput } from './resolver.types';

export type ModelAnalysis = {
  readonly graph: ValidatedModelGraph;
  readonly bindings: Record<string, Record<string, GraphqlModelBinding>>;
  /** Method names per resolver that are served as model operations; others are direct values. */
  readonly modelMethods: ReadonlyMap<string, ReadonlySet<string>>;
};

/** @throws {Error} from codegen.ts:fail */
function fail(reason: string): never {
  throw new Error(reason);
}

/** @throws {Error} from codegen.ts:fail */
const modelOperations = (input: ModelResolverInput): readonly ModelOperation[] =>
  input.methods.flatMap((method) => {
    const operation = readModelOperation(method, input);
    if (operation.kind === 'rejected')
      return fail(`${method.resolver}.${method.name}: ${operation.reason}`);
    return operation.kind === 'ok' ? [operation.value] : [];
  });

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

/** @throws {Error} from codegen.ts:fail */
const validated = (models: GraphqlModels, fields: GraphqlModelFields): ValidatedModelGraph => {
  const graph = validateModelGraph(models, fields);
  return graph.kind === 'ok' ? graph.value : fail(graph.reason);
};

/**
 * Validates model resolvers against the model types they reference and produces the single
 * representation that both SDL rendering and the runtime manifest consume.
 *
 * @throws {Error} from codegen.ts:fail
 */
export const analyzeGraphqlModels = (
  inputs: readonly ModelResolverInput[],
  typeCtx: import('../output/codegen').GraphqlTypeContext,
): ModelAnalysis => {
  const operations = inputs.flatMap(modelOperations);
  const [first] = inputs;
  if (!first) return { graph: validated({}, {}), bindings: {}, modelMethods: new Map() };
  const contract = resolveOwnership(operations, first);
  if (contract.kind === 'rejected') fail(contract.reason);
  const { models, fields } = contract.value;
  for (const name of models.keys()) {
    if (typeCtx.definitions.has(name)) fail(`Duplicate GraphQL type: ${name}`);
    typeCtx.definitions.set(name, { kind: 'model' });
  }
  return {
    graph: validated(
      record(models, (plan) => {
        const definition = readModelDefinition(plan, first, typeCtx);
        return definition.kind === 'ok' ? definition.value : fail(definition.reason);
      }),
      record(fields, (owned) => record(owned, ({ field }) => field)),
    ),
    bindings: record(fields, (owned) => record(owned, ({ binding }) => binding)),
    modelMethods: groupByResolver(operations),
  };
};
