import DataLoader from 'dataloader';
import { match } from 'ts-pattern';
import type {
  GraphqlModelBinding,
  GraphqlModelField,
  GraphqlModelFields,
  GraphqlModelProperty,
  GraphqlModelResultShape,
  GraphqlModelScalar,
  GraphqlModels,
  GraphqlModelValue,
  GraphqlProvider,
} from '../model.types';

type Source = Readonly<Record<string, unknown>>;
type MethodResult = { readonly value: unknown };
type Invoke = (
  binding: GraphqlModelBinding,
  positionalArgs: readonly unknown[],
  args: Readonly<Record<string, unknown>>,
) => Promise<{ readonly value: unknown }>;
type Options = {
  readonly models: GraphqlModels;
  readonly modelFields: GraphqlModelFields;
  readonly bindings: Readonly<Record<string, Readonly<Record<string, GraphqlModelBinding>>>>;
  readonly invoke: Invoke;
};
type BatchFieldLoader = {
  readonly parents: Map<string, Source>;
  readonly loader: DataLoader<string, MethodResult>;
};
/** A model reference as GraphQL carries it; every other property is read on demand. */
type Handle = { readonly id: string };
/** `present: false` keeps an omitted optional property apart from an explicit `undefined`. */
type Slot = { readonly present: boolean; readonly value: unknown };
type Operation = {
  readonly options: Options;
  readonly providers: Map<string, Promise<ReadonlyMap<string, unknown>>>;
  readonly fields: Map<string, BatchFieldLoader>;
};

const isModelId = (value: unknown): boolean => typeof value === 'string';

/**
 * @throws {Error} from model.lib.ts:identity
 */
const identity = (value: unknown): string => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('GraphQL model reference must be an object');
  }
  const id: unknown = Reflect.get(value, 'id');
  if (typeof id === 'string') return id;
  throw new Error('GraphQL model reference must have a string id');
};

const matchesPrimitive = (value: unknown, name: GraphqlModelScalar): boolean =>
  match(name)
    .with('ID', () => isModelId(value))
    .with('string', () => typeof value === 'string')
    .with('number', () => typeof value === 'number')
    .with('boolean', () => typeof value === 'boolean')
    .exhaustive();

const matchesOutputScalar = (value: unknown, name: GraphqlModelScalar): boolean =>
  matchesPrimitive(value, name) && (name !== 'number' || Number.isFinite(value));

const matchesValue = (value: unknown, descriptor: GraphqlModelValue): boolean =>
  match(descriptor)
    .with({ kind: 'enum' }, () => typeof value === 'string')
    .with(
      { kind: 'object' },
      () => typeof value === 'object' && value !== null && !Array.isArray(value),
    )
    .with({ kind: 'customScalar' }, () => value != null)
    .with({ kind: 'opaque' }, () => true)
    .with({ kind: 'primitive' }, ({ name }) => matchesPrimitive(value, name))
    .with({ kind: 'scalar' }, ({ name }) => matchesOutputScalar(value, name))
    .with({ kind: 'nullable' }, ({ inner }) => value === null || matchesValue(value, inner))
    .with({ kind: 'optional' }, ({ inner }) => value === undefined || matchesValue(value, inner))
    .with(
      { kind: 'array' },
      ({ item }) =>
        Array.isArray(value) &&
        Array.from(value).every((entry: unknown) => matchesValue(entry, item)),
    )
    .exhaustive();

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

// Calling the intrinsic observes native promises without touching reference extras such as `then`.
const observeNativePromise = (value: unknown): boolean => {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  try {
    return Boolean(
      Promise.prototype.then.call(
        value,
        () => undefined,
        () => undefined,
      ),
    );
  } catch {
    return false;
  }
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

/** @throws {Error} */
const validateSource = (
  model: string,
  properties: readonly GraphqlModelProperty[],
  id: string,
  value: unknown,
): ReadonlyMap<string, unknown> => {
  const row = requireData(model, id, value);
  const source = new Map<string, unknown>();
  for (const property of properties) {
    if (property.name === 'id') continue;
    if (!Reflect.has(row, property.name)) {
      if (property.optional) continue;
      throw new Error(`GraphQL provider omitted ${model}.${property.name}`);
    }
    const supplied: unknown = Reflect.get(row, property.name);
    if (!matchesValue(supplied, property.value))
      throw new Error(`GraphQL provider returned invalid ${model}.${property.name}`);
    source.set(property.name, supplied);
  }
  return source;
};

const schedule = (callback: () => void): void => {
  setTimeout(callback, 0);
};

/**
 * Async so that an invalid list element fails only at its own GraphQL path.
 * @throws {Error} from model.lib.ts:hydrateOne
 */
const hydrateOne = async (value: unknown, nullable: boolean): Promise<Handle | null> => {
  if (value === null && nullable) return null;
  return { id: identity(value) };
};

/**
 * Hands GraphQL only ids; their properties are resolved when a selection or dependency asks.
 * @throws {Error} from model.lib.ts:hydrate
 */
const hydrate = (value: unknown, shape: GraphqlModelResultShape): unknown => {
  if (shape.kind === 'one') return hydrateOne(value, shape.nullable);
  if (value === null && shape.nullable) return null;
  if (!Array.isArray(value)) throw new Error('GraphQL model reference list must be an array');
  return Array.from(value, (item: unknown) => hydrateOne(item, shape.itemNullable));
};

/**
 * @throws {Error} from model.lib.ts:field
 */
const field = (operation: Operation, typeName: string, fieldName: string): GraphqlModelField => {
  const descriptor = operation.options.modelFields[typeName]?.[fieldName];
  if (!descriptor) throw new Error(`GraphQL model field missing: ${typeName}.${fieldName}`);
  return descriptor;
};

/**
 * @throws {Error} from model.lib.ts:bindingOf
 */
const bindingOf = (operation: Operation, typeName: string, fieldName: string) => {
  const binding = operation.options.bindings[typeName]?.[fieldName];
  if (!binding) throw new Error(`GraphQL model field binding missing: ${typeName}.${fieldName}`);
  return binding;
};

const isReferenceObject = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  isModelId(Reflect.get(value, 'id'));

// Preserve reference extras while accepting Promise-compatible query implementations.
const referenceResult = async (
  result: MethodResult,
  shape: GraphqlModelResultShape,
): Promise<MethodResult> => {
  const value = result.value;
  if (value instanceof Promise) return { value: await value };
  const immediate = shape.kind === 'many' ? Array.isArray(value) : isReferenceObject(value);
  if (value === null || immediate) return result;
  return { value: await value };
};

const batchField = (
  operation: Operation,
  key: string,
  binding: GraphqlModelBinding,
  args: Readonly<Record<string, unknown>>,
): BatchFieldLoader => {
  const existing = operation.fields.get(key);
  if (existing) return existing;
  const parents = new Map<string, Source>();
  const loader = new DataLoader<string, MethodResult>(
    async (ids) => {
      const inputs = ids.map((id) => {
        const selected = parents.get(id);
        if (!selected) throw new Error('GraphQL batch field parent missing');
        return selected;
      });
      const result = await operation.options.invoke(binding, [inputs], args);
      const values = completeMap(await result.value, ids);
      return ids.map((id) => ({ value: values.get(id) }));
    },
    { batchScheduleFn: schedule },
  );
  const entry = { parents, loader };
  operation.fields.set(key, entry);
  return entry;
};

/** @throws {Error} from model.lib.ts:invokeField */
const invokeField = async (
  operation: Operation,
  typeName: string,
  fieldName: string,
  descriptor: Exclude<GraphqlModelField, { kind: 'query' }>,
  id: string,
  args: Readonly<Record<string, unknown>>,
): Promise<MethodResult> => {
  const binding = bindingOf(operation, typeName, fieldName);
  const input = await dependencies(operation, typeName, id, descriptor.dependencies);
  if (descriptor.mode === 'single') return operation.options.invoke(binding, [input], args);
  const entry = batchField(operation, `${typeName}.${fieldName}`, binding, args);
  entry.parents.set(id, input);
  return entry.loader.load(id);
};

/** @throws {Error} */
const loadSource = async (
  operation: Operation,
  model: string,
  group: GraphqlProvider,
  properties: readonly GraphqlModelProperty[],
  id: string,
): Promise<ReadonlyMap<string, unknown>> => {
  const input = await dependencies(operation, model, id, group.dependencies);
  const binding = group.provider;
  if (group.mode === 'single') {
    const { value } = await operation.options.invoke(binding, [input], {});
    // Awaiting an ordinary row would read an unrelated `then` getter.
    const row = group.awaitResult || observeNativePromise(value) ? await value : value;
    return validateSource(model, properties, id, row);
  }
  const entry = batchField(
    operation,
    JSON.stringify([model, binding.resolver, binding.method]),
    binding,
    {},
  );
  entry.parents.set(id, input);
  const result = await entry.loader.load(id);
  return validateSource(model, properties, id, result.value);
};

/** @throws {Error} */
const readProperty = async (
  operation: Operation,
  model: string,
  id: string,
  name: string,
): Promise<Slot> => {
  if (name === 'id') return { present: true, value: id };
  const definition = operation.options.models[model];
  const group =
    definition?.kind === 'grouped'
      ? definition.providers.find((item) => item.outputs.includes(name))
      : undefined;
  if (!group || !definition)
    throw new Error(`GraphQL model property has no resolver: ${model}.${name}`);
  const { resolver, method } = group.provider;
  const key = JSON.stringify([model, resolver, method, id]);
  let pending = operation.providers.get(key);
  if (!pending) {
    const properties = definition.properties.filter((p) => group.outputs.includes(p.name));
    pending = loadSource(operation, model, group, properties, id);
    operation.providers.set(key, pending);
  }
  const source = await pending;
  return { present: source.has(name), value: source.get(name) };
};

/** @throws {Error} from model.lib.ts:dependencies */
const dependencies = async (
  operation: Operation,
  model: string,
  id: string,
  names: readonly string[],
): Promise<Source> => {
  const slots = await Promise.all(names.map((name) => readProperty(operation, model, id, name)));
  return Object.fromEntries(
    names.flatMap((name, index) => (slots[index]?.present ? [[name, slots[index].value]] : [])),
  );
};

/** Creates loaders whose lifetime is exactly one GraphQL operation. */
export const createGraphqlModelExecution = (options: Options) => {
  const operation: Operation = {
    options,
    providers: new Map(),
    fields: new Map(),
  };
  return {
    resolveQuery: async (
      typeName: string,
      fieldName: string,
      binding: GraphqlModelBinding,
      args: Readonly<Record<string, unknown>>,
    ): Promise<unknown> => {
      const descriptor = field(operation, typeName, fieldName);
      if (descriptor.kind !== 'query')
        throw new Error('GraphQL model query binding has the wrong kind');
      const result = await options.invoke(binding, [], args);
      const resolved = await referenceResult(result, descriptor.shape);
      return hydrate(resolved.value, descriptor.shape);
    },
    resolveField: async (
      typeName: string,
      fieldName: string,
      parent: unknown,
      args: Readonly<Record<string, unknown>>,
    ): Promise<unknown> => {
      const id = identity(parent);
      const descriptor = operation.options.modelFields[typeName]?.[fieldName];
      if (descriptor?.kind === 'query')
        throw new Error('GraphQL model field binding has the wrong kind');
      if (descriptor?.kind !== 'relation')
        return (await readProperty(operation, typeName, id, fieldName)).value;
      const result = await invokeField(operation, typeName, fieldName, descriptor, id, args);
      const resolved =
        descriptor.mode === 'single' ? await referenceResult(result, descriptor.shape) : result;
      return hydrate(resolved.value, descriptor.shape);
    },
  };
};
