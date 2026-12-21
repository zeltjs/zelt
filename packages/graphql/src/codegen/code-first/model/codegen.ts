import type { GraphqlModelDefinition, GraphqlModelField } from '../../../runtime/model.types';
import { hasGraphqlArgsCall } from '../arguments/main';
import type { ResolverInput } from '../resolver.types';
import type { ModelOperation } from './operation/main';
import { notAModelOperation, readModelOperation } from './operation/main';
import { resolveOwnership } from './ownership.lib';
import type { ModelMethod } from './resolver.types';
import type { ModelTypeReader } from './typescript/main';
import type { Read } from './typescript/read.types';

export type ModelAnalysis = {
  readonly models: Record<string, GraphqlModelDefinition>;
  readonly fields: Record<string, Record<string, GraphqlModelField>>;
  readonly bindings: Record<string, Record<string, { resolver: string; method: string }>>;
  /** Method names per resolver that are served as model operations; others are direct values. */
  readonly modelMethods: ReadonlyMap<string, ReadonlySet<string>>;
};

type MethodRead = { readonly method: ModelMethod; readonly operation: Read<ModelOperation> };

/** @throws {Error} from codegen.ts:fail */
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
 * @throws {Error} from codegen.ts:fail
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

/**
 * Validates model resolvers against the model types they reference and produces the single
 * representation that both SDL rendering and the runtime manifest consume.
 *
 * @throws {Error} from codegen.ts:fail
 */
export const analyzeGraphqlModels = (inputs: readonly ResolverInput[]): ModelAnalysis => {
  const classes = inputs.map((input) => {
    const reader: ModelTypeReader = { checker: input.checker, ts: input.ts };
    const methods: readonly ModelMethod[] = [
      ...input.roots.map((method) => ({
        ...method,
        hasArgs: hasGraphqlArgsCall(
          method.declaration,
          method.declaration.getSourceFile(),
          input.ts,
        ),
      })),
      ...input.modelMethods,
    ];
    const reads = methods.map((method) => ({
      method,
      operation: readModelOperation(method, reader),
    }));
    return { input, reader, reads };
  });
  const modelClasses = classes.filter(({ reads }) =>
    reads.some(({ operation }) => operation.kind !== 'absent'),
  );
  const operations = modelClasses.flatMap(({ reads, reader }) =>
    reads.flatMap((read) => modelOperations(read, reader)),
  );
  const [first] = classes;
  if (!first) return { models: {}, fields: {}, bindings: {}, modelMethods: new Map() };
  const contract = resolveOwnership(operations, first.reader);
  if (contract.kind === 'rejected') fail(contract.reason);
  const { models, fields } = contract.value;
  return {
    models: record(models, (definition) => definition),
    fields: record(fields, (owned) => record(owned, ({ field }) => field)),
    bindings: record(fields, (owned) => record(owned, ({ binding }) => binding)),
    modelMethods: groupByResolver(operations),
  };
};
