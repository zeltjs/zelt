import DataLoader from 'dataloader';
import { readModelRefId } from '../../authoring/model-ref/main';
import type { EnumMembership } from '../enum/main';
import type { MethodResult } from '../invocation/main';
import { observeNativePromise } from '../invocation/main';
import type { GraphqlModelBinding, GraphqlModelField, GraphqlModelProperty } from '../model.types';
import type { FieldSource, ValidatedModelGraph, ValidatedProvider } from '../model-contract/main';
import { matchesValue } from '../value/main';
import { readOwnEntry } from './record.lib';

type Source = Readonly<Record<string, unknown>>;

type Invoke = (
  binding: GraphqlModelBinding,
  positionalArgs: readonly unknown[],
  args: Readonly<Record<string, unknown>>,
) => Promise<MethodResult>;
type Options = {
  readonly graph: ValidatedModelGraph;
  readonly isEnumMember: EnumMembership;
  readonly invoke: Invoke;
};
type FieldPlan = ValidatedProvider | GraphqlModelField;
type BatchFieldLoader = {
  readonly parents: Map<string, Source>;
  readonly loader: DataLoader<string, MethodResult>;
};
type Slot = {
  readonly present: boolean;
  readonly value: unknown;
  readonly property?: GraphqlModelProperty;
};
type ProviderRow = ReadonlyMap<string, () => Promise<Slot>>;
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
  const pending = load();
  rows.set(id, pending);
  return pending;
};

type Operation = {
  readonly options: Options;
  readonly providers: Cache<ValidatedProvider, ProviderRow>;
  readonly relations: Cache<GraphqlModelField, MethodResult>;
  readonly fields: Map<FieldPlan, BatchFieldLoader>;
};

/**
 * @throws {Error} from model.lib.ts:identity
 */
const identity = (value: unknown): string => {
  const result = readModelRefId(value);
  if (result.kind === 'rejected') throw new Error(result.reason);
  return result.value;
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
const requireData = (model: string, id: string, value: unknown): object => {
  if (value === null || value === undefined)
    throw new Error(`GraphQL provider returned no data for a requested ${model} id`);
  if (typeof value !== 'object' || Array.isArray(value))
    throw new Error('GraphQL model data must be an object');
  if (Reflect.has(value, 'id') && identity(value) !== id)
    throw new Error(`GraphQL provider returned a mismatched id for ${model}`);
  return value;
};

// Cache a declared property only when a selection or dependency asks for it.
const propertyReader = (row: object, property: GraphqlModelProperty) => {
  let pending: Promise<Slot> | undefined;
  return () => {
    pending ??= Promise.resolve().then(() => {
      const value: unknown = Reflect.get(row, property.name);
      return { present: true, value, property };
    });
    return pending;
  };
};

/** @throws {Error} */
const providerRow = (
  model: string,
  properties: readonly GraphqlModelProperty[],
  id: string,
  value: unknown,
): ProviderRow => {
  const row = requireData(model, id, value);
  const source = new Map<string, () => Promise<Slot>>();
  for (const property of properties) {
    if (!Reflect.has(row, property.name)) {
      if (property.optional) continue;
      throw new Error(`GraphQL provider omitted ${model}.${property.name}`);
    }
    source.set(property.name, propertyReader(row, property));
  }
  return source;
};

const schedule = (callback: () => void): void => {
  setTimeout(callback, 0);
};

/** @throws {Error} */
const sourceOf = (operation: Operation, model: string, name: string): FieldSource => {
  const source = readOwnEntry(operation.options.graph.models, model)?.sources.get(name);
  if (!source) throw new Error(`GraphQL model property has no resolver: ${model}.${name}`);
  return source;
};

const batchField = (
  operation: Operation,
  plan: FieldPlan,
  args: Readonly<Record<string, unknown>>,
): BatchFieldLoader => {
  const existing = operation.fields.get(plan);
  if (existing) return existing;
  const parents = new Map<string, Source>();
  const loader = new DataLoader<string, MethodResult>(
    async (ids) => {
      const inputs = ids.map((id) => {
        const selected = parents.get(id);
        if (!selected) throw new Error('GraphQL batch field parent missing');
        return selected;
      });
      const result = await operation.options.invoke(plan.invocation, [inputs], args);
      const values = completeMap(result.value, ids);
      return ids.map((id) => ({ value: values.get(id) }));
    },
    { batchScheduleFn: schedule },
  );
  const entry = { parents, loader };
  operation.fields.set(plan, entry);
  return entry;
};

/** @throws {Error} from model.lib.ts:invokeField */
const invokeField = async (
  operation: Operation,
  typeName: string,
  descriptor: FieldPlan,
  id: string,
  args: Readonly<Record<string, unknown>>,
): Promise<MethodResult> => {
  const binding = descriptor.invocation;
  const input = await dependencies(operation, typeName, id, descriptor.dependencies);
  if (descriptor.mode === 'single') return operation.options.invoke(binding, [input], args);
  const entry = batchField(operation, descriptor, args);
  entry.parents.set(id, input);
  return entry.loader.load(id);
};

/** @throws {Error} */
const loadSource = async (
  operation: Operation,
  model: string,
  group: ValidatedProvider,
  id: string,
): Promise<ProviderRow> => {
  const result = await invokeField(operation, model, group, id, {});
  return providerRow(model, group.properties, id, result.value);
};

/** @throws {Error} */
const readProperty = async (
  operation: Operation,
  model: string,
  id: string,
  name: string,
  owner: FieldSource,
): Promise<Slot> => {
  if (owner.kind === 'identity') return { present: true, value: id };
  if (owner.kind !== 'provider') throw new Error(`Invalid model dependency: ${model}.${name}`);
  const group = owner.provider;
  const source = await oncePerId(operation.providers, group, id, () =>
    loadSource(operation, model, group, id),
  );
  return source.get(name)?.() ?? { present: false, value: undefined };
};

/** @throws {Error} from model.lib.ts:dependencies */
const dependencies = async (
  operation: Operation,
  model: string,
  id: string,
  names: readonly string[],
): Promise<Source> => {
  const slots = await Promise.all(
    names.map((name) => readProperty(operation, model, id, name, sourceOf(operation, model, name))),
  );
  for (const [index, slot] of slots.entries()) {
    if (
      slot.property &&
      !matchesValue(slot.value, slot.property.value, operation.options.isEnumMember)
    )
      throw new Error(`GraphQL provider returned invalid ${model}.${names[index]}`);
  }
  return Object.fromEntries(
    names.flatMap((name, index) => (slots[index]?.present ? [[name, slots[index].value]] : [])),
  );
};

/** Creates loaders whose lifetime is exactly one GraphQL operation. */
export const createGraphqlModelExecution = (options: Options) => {
  const operation: Operation = {
    options,
    providers: new Map(),
    relations: new Map(),
    fields: new Map(),
  };
  return {
    resolveField: async (
      typeName: string,
      fieldName: string,
      parent: unknown,
      args: Readonly<Record<string, unknown>>,
    ): Promise<MethodResult & { readonly property?: GraphqlModelProperty }> => {
      const id = identity(parent);
      const owner = sourceOf(operation, typeName, fieldName);
      if (owner.kind === 'relation')
        return oncePerId(operation.relations, owner.relation, id, () =>
          invokeField(operation, typeName, owner.relation, id, args),
        );
      return readProperty(operation, typeName, id, fieldName, owner);
    },
  };
};
