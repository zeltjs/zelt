import DataLoader from 'dataloader';
import { createReferenceResolver } from '../../authoring/model-ref/main';
import type { MethodResult } from '../invocation/main';
import { observeNativePromise } from '../invocation/main';
import type { GraphqlModelBinding, ModelResolver } from '../model.types';
import type { FieldSource, ValidatedModelGraph } from '../model-contract/main';
import { isPrototypeKey } from '../names/main';
import { hasDataProperty, readOwnEntry } from './record.lib';

type Source = Readonly<Record<string, unknown>>;

type Invoke = (
  binding: GraphqlModelBinding,
  positionalArgs: readonly unknown[],
  args: Readonly<Record<string, unknown>>,
) => Promise<MethodResult>;
type Options = {
  readonly graph: ValidatedModelGraph;
  readonly invoke: Invoke;
};

type BatchFieldLoader = {
  readonly parents: Map<string, Source>;
  readonly loader: DataLoader<string, MethodResult>;
};
type Slot = {
  readonly present: boolean;
  readonly value: unknown;
};
type ReadField = (name: string) => Promise<Slot>;
type Cache<Key, T> = Map<Key, Map<string, Promise<T>>>;

const oncePerId = <Key, T>(
  cache: Cache<Key, T>,
  plan: Key,
  id: string,
  load: () => Promise<T>,
): Promise<T> => {
  let rows = cache.get(plan);
  if (!rows) {
    rows = new Map();
    cache.set(plan, rows);
  }
  const existing = rows.get(id);
  if (existing) return existing;
  // Publish the pending row before following dependencies, regardless of graph depth.
  const pending = Promise.resolve().then(load);
  rows.set(id, pending);
  return pending;
};

type RootExecution = {
  readonly options: Options;
  readonly resolveReference: ReturnType<typeof createReferenceResolver>;
  readonly results: Cache<ModelResolver, ReadField>;
  readonly fields: Map<ModelResolver, BatchFieldLoader>;
};

/** @throws {Error} from model.lib.ts:nativeMap */
const nativeMap = (value: unknown): ReadonlyMap<unknown, unknown> => {
  if (value instanceof Map) return value;
  const entries = new Map<unknown, unknown>();
  try {
    Map.prototype.forEach.call(value, (entry: unknown, key: unknown) => {
      entries.set(key, entry);
    });
  } catch {
    throw new Error('GraphQL model batch must return a Map');
  }
  return entries;
};

/**
 * @throws {Error} from model.lib.ts:completeMap
 */
const completeMap = (value: unknown, ids: readonly string[]): ReadonlyMap<unknown, unknown> => {
  const entries = nativeMap(value);
  rejectPromiseMapValues(entries.values());
  // Keys beyond the requested ids are never read, so only missing ids break the contract.
  if (ids.some((id) => !entries.has(id))) {
    throw new Error('GraphQL model batch Map must contain every requested ID');
  }
  return entries;
};

/** @throws {Error} from model.lib.ts:rejectPromiseMapValues */
const rejectPromiseMapValues = (values: Iterable<unknown>): void => {
  let invalid = false;
  for (const value of values) {
    if (observeNativePromise(value)) invalid = true;
  }
  if (invalid) throw new Error('GraphQL batch Map values must not be Promises');
};

/** @throws {Error} */
const requireData = (root: RootExecution, model: string, id: string, value: unknown): object => {
  if (value === null || value === undefined)
    throw new Error(`GraphQL provider returned no data for a requested ${model} id`);
  if (typeof value !== 'object' || Array.isArray(value))
    throw new Error('GraphQL model data must be an object');
  if (Reflect.has(value, 'id') && root.resolveReference(value).id !== id)
    throw new Error(`GraphQL provider returned a mismatched id for ${model}`);
  return value;
};

// Read only selected properties. Aliases and dependencies share the same getter result.
const readRow = (row: object): ReadField => {
  const slots = new Map<string, Promise<Slot>>();
  return (name) => {
    const previous = slots.get(name);
    if (previous) return previous;
    const slot = Promise.resolve().then(() => {
      if (!hasDataProperty(row, name)) return { present: false, value: undefined };
      const value: unknown = Reflect.get(row, name);
      return { present: true, value };
    });
    slots.set(name, slot);
    return slot;
  };
};

const schedule = (callback: () => void): void => {
  setTimeout(callback, 0);
};

/** @throws {Error} */
const sourceOf = (root: RootExecution, model: string, name: string): FieldSource => {
  const source = readOwnEntry(root.options.graph.models, model)?.sources.get(name);
  if (!source) throw new Error(`GraphQL model property has no resolver: ${model}.${name}`);
  return source;
};

const batchField = (
  root: RootExecution,
  plan: ModelResolver,
  args: Readonly<Record<string, unknown>>,
): BatchFieldLoader => {
  const existing = root.fields.get(plan);
  if (existing) return existing;
  const parents = new Map<string, Source>();
  const loader = new DataLoader<string, MethodResult>(
    async (ids) => {
      const inputs = ids.map((id) => {
        const selected = parents.get(id);
        if (!selected) throw new Error('GraphQL batch field parent missing');
        return selected;
      });
      const result = await root.options.invoke(plan.invocation, [inputs], args);
      const values = completeMap(result.value, ids);
      return ids.map((id) => ({ value: values.get(id) }));
    },
    { batchScheduleFn: schedule },
  );
  const entry = { parents, loader };
  root.fields.set(plan, entry);
  return entry;
};

/** @throws {Error} from model.lib.ts:invokeField */
const invokeField = async (
  root: RootExecution,
  typeName: string,
  descriptor: ModelResolver,
  id: string,
  args: Readonly<Record<string, unknown>>,
): Promise<MethodResult> => {
  const binding = descriptor.invocation;
  const { input } = await dependencies(root, typeName, id, descriptor.dependencies);
  if (descriptor.mode === 'single') return root.options.invoke(binding, [input], args);
  const entry = batchField(root, descriptor, args);
  entry.parents.set(id, input);
  return entry.loader.load(id);
};

/** @throws {Error} */
const readProperty = async (
  root: RootExecution,
  model: string,
  id: string,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<Slot> => {
  const owner = sourceOf(root, model, name);
  if (owner.kind === 'identity') return { present: true, value: id };
  const plan = owner.kind === 'provider' ? owner.provider : owner.relation;
  const read = await oncePerId(root.results, plan, id, async () => {
    const { value } = await invokeField(
      root,
      model,
      plan,
      id,
      owner.kind === 'relation' ? args : {},
    );
    if (owner.kind === 'relation') return () => Promise.resolve({ present: true, value });
    return readRow(requireData(root, model, id, value));
  });
  return read(name);
};

/** @throws {Error} from model.lib.ts:dependencies */
const dependencies = async (
  root: RootExecution,
  model: string,
  id: string,
  names: readonly string[],
): Promise<{ readonly input: Source }> => {
  const slots = await Promise.all(names.map((name) => readProperty(root, model, id, name, {})));
  // An inherited method must not fill in a missing selected property.
  const shadowsPrototype = names.some(
    (name, index) => !slots[index]?.present && isPrototypeKey(name),
  );
  const input: Record<string, unknown> = shadowsPrototype ? { __proto__: null } : {};
  names.forEach((name, index) => {
    const slot = slots[index];
    if (slot?.present)
      Object.defineProperty(input, name, {
        value: slot.value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
  });
  return { input };
};

/** Each root field owns its loaders and model results. */
export const createGraphqlModelExecution = (options: Options) => {
  const root: RootExecution = {
    options,
    resolveReference: createReferenceResolver(),
    results: new Map(),
    fields: new Map(),
  };
  return {
    resolveReference: root.resolveReference,
    resolveField: async (
      typeName: string,
      fieldName: string,
      parent: unknown,
      args: Readonly<Record<string, unknown>>,
    ): Promise<MethodResult> => {
      const { id } = root.resolveReference(parent);
      const { value } = await readProperty(root, typeName, id, fieldName, args);
      return { value };
    },
  };
};
