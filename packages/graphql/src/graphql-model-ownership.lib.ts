import type {
  GraphqlModelBinding,
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelProperty,
} from './graphql-model.types';
import type { ModelTypeReader } from './graphql-model-checker.lib';
import { typeText } from './graphql-model-checker.lib';
import type { ModelDeclaration } from './graphql-model-declaration.lib';
import { isPublicName, isScalarId, readModelDeclaration } from './graphql-model-declaration.lib';
import { isModelRelationType, resolvePublicModelValue } from './graphql-model-discovery.lib';
import type { ModelMethod } from './graphql-model-method.lib';
import type { ModelOperation } from './graphql-model-operation.lib';
import type { Result } from './graphql-model-read.lib';
import { ok, rejected } from './graphql-model-read.lib';
import { readModelValue } from './graphql-model-value.lib';
import type { TsOutputContext } from './graphql-ts-output.lib';

type Outcome<T> = Result<T>;

type Type = import('typescript').Type;

type Resolved = { readonly field: GraphqlModelField; readonly binding: GraphqlModelBinding };

/** Every model with its definition, and every GraphQL field with the method resolving it. */
export type ModelContract = {
  readonly models: ReadonlyMap<string, GraphqlModelDefinition>;
  readonly fields: ReadonlyMap<string, ReadonlyMap<string, Resolved>>;
};

export type DiscoveredModelRef = {
  readonly model: Type;
  readonly origin: ModelMethod;
};

export type CollectedModel = {
  readonly declaration: ModelDeclaration;
  readonly origin: ModelMethod;
};

type Models = ReadonlyMap<Type, CollectedModel>;
type Provider = Extract<ModelOperation, { kind: 'provider' }>;
type FieldOperation = Exclude<ModelOperation, Provider>;
type ComputedOperation = Extract<ModelOperation, { kind: 'computed' }>;
type Definitions = ReadonlyMap<Type, GraphqlModelDefinition>;
type Fields = Map<string, Map<string, Resolved>>;

const at = (method: ModelMethod, reason: string): Outcome<never> =>
  rejected(`${method.resolver}.${method.name}: ${reason}`);

const nameOf = (models: Models, type: Type): string => models.get(type)?.declaration.name ?? '';

/** Model types become GraphQL types under their own name, so names must be unique. */
export const collectModels = (
  references: readonly DiscoveredModelRef[],
  reader: ModelTypeReader,
): Outcome<{ readonly models: Models; readonly nameByType: ReadonlyMap<Type, string> }> => {
  const models = new Map<Type, CollectedModel>();
  const nameByType = new Map<Type, string>();
  const names = new Set<string>();
  for (const { model: type, origin } of references) {
    if (models.has(type)) continue;
    const declaration = readModelDeclaration(type, reader);
    if (declaration.kind === 'rejected') return at(origin, declaration.reason);
    const { name } = declaration.value;
    if (names.has(name)) return at(origin, `another model type is already named ${name}`);
    names.add(name);
    models.set(type, { declaration: declaration.value, origin });
    nameByType.set(type, name);
  }
  return ok({ models, nameByType });
};

/** A model has at most one provider. */
const collectProviders = (
  operations: readonly ModelOperation[],
  models: Models,
): Outcome<ReadonlyMap<Type, Provider>> => {
  const providers = new Map<Type, Provider>();
  for (const operation of operations) {
    if (operation.kind !== 'provider') continue;
    const { model } = operation.parent.ref;
    if (providers.has(model))
      return at(operation.method, `duplicate provider for model ${nameOf(models, model)}`);
    providers.set(model, operation);
  }
  return ok(providers);
};

/** @throws {Error} from graphql-model-discovery.lib.ts:resolvePublicModelValue */
const resolveSuppliedProperty = async (
  declaration: ModelDeclaration,
  key: string,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<GraphqlModelProperty>> => {
  const symbol = declaration.properties.get(key);
  if (!symbol) return rejected(`${declaration.name} has no property ${key}`);
  const optional = Boolean(symbol.flags & reader.ts.SymbolFlags.Optional);
  const propType = reader.checker.getTypeOfSymbol(symbol);
  if (key.startsWith('$')) {
    return ok({ name: key, optional, value: readModelValue(propType, reader) });
  }
  if (!isPublicName(key)) return rejected(`invalid public property ${key}`);
  if (isModelRelationType(propType, modelTypes, reader)) {
    return rejected(
      `${declaration.name}.${key} is a model relation; resolve model references with @Relation`,
    );
  }
  const value = await resolvePublicModelValue(
    declaration.name,
    key,
    symbol,
    propType,
    optional,
    reader,
    outputCtx,
  );
  return ok({ name: key, optional, value });
};

/**
 * The properties a reference is hydrated with; they always include a scalar id.
 * @throws {Error} from graphql-model-ownership.lib.ts:resolveSuppliedProperty
 */
const hydratedProperties = async (
  model: CollectedModel,
  method: ModelMethod,
  keys: readonly string[],
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<readonly GraphqlModelProperty[]>> => {
  const properties: GraphqlModelProperty[] = [];
  for (const key of keys) {
    const property = await resolveSuppliedProperty(
      model.declaration,
      key,
      modelTypes,
      reader,
      outputCtx,
    );
    if (property.kind === 'rejected') return at(method, property.reason);
    properties.push(property.value);
  }
  if (!properties.some(isScalarId))
    return at(method, `model ${model.declaration.name} requires a non-null scalar id`);
  return ok(properties);
};

/**
 * A model with a provider is hydrated from it; without one, only its id is known.
 * @throws {Error} from graphql-model-ownership.lib.ts:hydratedProperties
 */
const defineModel = async (
  model: CollectedModel,
  provider: Provider | undefined,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<GraphqlModelDefinition>> => {
  if (!provider) {
    const props = await hydratedProperties(
      model,
      model.origin,
      ['id'],
      modelTypes,
      reader,
      outputCtx,
    );
    return props.kind === 'rejected' ? props : ok({ kind: 'identity', properties: props.value });
  }
  // The input id is part of every supplied row even when the provider's Pick omits it.
  const keys = [...new Set(['id', ...provider.supplies])];
  const props = await hydratedProperties(
    model,
    provider.method,
    keys,
    modelTypes,
    reader,
    outputCtx,
  );
  if (props.kind === 'rejected') return props;
  return ok({
    kind: 'provided',
    provider: { resolver: provider.method.resolver, method: provider.method.name },
    mode: provider.parent.batch ? 'batch' : 'single',
    properties: props.value,
  });
};

/** @throws {Error} from graphql-model-ownership.lib.ts:defineModel */
const defineModels = async (
  models: Models,
  providers: ReadonlyMap<Type, Provider>,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<Definitions>> => {
  const definitions = new Map<Type, GraphqlModelDefinition>();
  for (const [type, model] of models) {
    const definition = await defineModel(model, providers.get(type), modelTypes, reader, outputCtx);
    if (definition.kind === 'rejected') return definition;
    definitions.set(type, definition.value);
  }
  return ok(definitions);
};

const suppliedNames = (definitions: Definitions, model: Type): readonly string[] =>
  (definitions.get(model)?.properties ?? []).map(({ name }) => name);

/** A field method resolves what the provider does not supply. */
const checkAgainstSupply = (
  operation: FieldOperation,
  owner: string,
  definitions: Definitions,
): Outcome<null> => {
  if (operation.kind === 'query') return ok(null);
  const { method, parent } = operation;
  if (suppliedNames(definitions, parent.ref.model).includes(method.fieldName))
    return at(
      method,
      `duplicate field ${owner}.${method.fieldName}: the provider already supplies it`,
    );
  return ok(null);
};

/** @throws {Error} from graphql-model-discovery.lib.ts:resolvePublicModelValue */
const resolveComputedField = async (
  operation: ComputedOperation,
  owner: string,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<GraphqlModelField>> => {
  const { method, parent, symbol, declaredType, resultType } = operation;
  const qualified = `${owner}.${method.fieldName}`;
  if (isModelRelationType(declaredType, modelTypes, reader)) {
    return at(method, `${qualified} is a model relation; resolve model references with @Relation`);
  }
  if (!reader.checker.isTypeAssignableTo(resultType, declaredType)) {
    return at(
      method,
      `returns ${typeText(resultType, reader)}, which is not assignable to ${qualified}: ${typeText(declaredType, reader)}`,
    );
  }
  const optional = Boolean(symbol.flags & reader.ts.SymbolFlags.Optional);
  const resolved = await resolvePublicModelValue(
    owner,
    method.fieldName,
    symbol,
    declaredType,
    optional,
    reader,
    outputCtx,
  );
  const value =
    optional && resolved.kind !== 'optional' && resolved.kind !== 'output'
      ? { kind: 'optional' as const, inner: resolved }
      : resolved;
  return ok({
    kind: 'computed',
    dependencies: [...parent.ref.keys],
    mode: parent.batch ? 'batch' : 'single',
    value,
  });
};

/** @throws {Error} from graphql-model-ownership.lib.ts:resolveComputedField */
const resolveFieldOperation = async (
  operation: FieldOperation,
  models: Models,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<{ readonly owner: string; readonly field: GraphqlModelField }>> => {
  if (operation.kind === 'query') {
    const { model, shape } = operation.reference;
    return ok({ owner: 'Query', field: { kind: 'query', target: nameOf(models, model), shape } });
  }
  const owner = nameOf(models, operation.parent.ref.model);
  if (operation.kind === 'computed') {
    const computed = await resolveComputedField(operation, owner, modelTypes, reader, outputCtx);
    return computed.kind === 'rejected' ? computed : ok({ owner, field: computed.value });
  }
  const target = nameOf(models, operation.target);
  return ok({
    owner,
    field: {
      kind: 'relation',
      target,
      shape: operation.shape,
      dependencies: [...operation.parent.ref.keys],
      mode: operation.parent.batch ? 'batch' : 'single',
    },
  });
};

const registerResolvedField = (
  fields: Fields,
  owner: string,
  method: ModelMethod,
  field: GraphqlModelField,
): Outcome<null> => {
  const owned = fields.get(owner) ?? new Map<string, Resolved>();
  if (owned.has(method.fieldName))
    return at(method, `duplicate field ${owner}.${method.fieldName}`);
  owned.set(method.fieldName, {
    field,
    binding: { resolver: method.resolver, method: method.name },
  });
  fields.set(owner, owned);
  return ok(null);
};

/** @throws {Error} from graphql-model-ownership.lib.ts:resolveFieldOperation */
const collectFields = async (
  operations: readonly ModelOperation[],
  models: Models,
  definitions: Definitions,
  modelTypes: ReadonlySet<Type>,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<Fields>> => {
  const fields: Fields = new Map();
  for (const operation of operations) {
    if (operation.kind === 'provider') continue;
    const ownerName =
      operation.kind === 'query' ? 'Query' : nameOf(models, operation.parent.ref.model);
    const supply = checkAgainstSupply(operation, ownerName, definitions);
    if (supply.kind === 'rejected') return supply;
    const resolved = await resolveFieldOperation(operation, models, modelTypes, reader, outputCtx);
    if (resolved.kind === 'rejected') return resolved;
    const added = registerResolvedField(
      fields,
      resolved.value.owner,
      operation.method,
      resolved.value.field,
    );
    if (added.kind === 'rejected') return added;
  }
  return ok(fields);
};

type DependentOperation = Exclude<FieldOperation, { kind: 'query' }>;

/**
 * A field depends on values of its own model: supplied ones or other computed fields.
 * Relations are excluded because they yield references to another model, not values.
 */
const checkDependencySources = (
  operation: DependentOperation,
  owner: string,
  definitions: Definitions,
  fields: Fields,
): Outcome<null> => {
  const { method, parent } = operation;
  const supplied = suppliedNames(definitions, parent.ref.model);
  for (const key of parent.ref.keys) {
    if (supplied.includes(key)) continue;
    const kind = fields.get(owner)?.get(key)?.field.kind;
    if (kind === 'computed') continue;
    if (kind === 'relation')
      return at(
        method,
        `dependency ${key} is a relation; depend on the properties ${owner}.${key} is resolved from`,
      );
    return at(method, `unknown source dependency ${key}: ${owner} does not supply or resolve it`);
  }
  return ok(null);
};

/** Computed fields resolve their dependencies first, so a cycle could never finish. */
const findCycle = (owned: ReadonlyMap<string, Resolved>): readonly string[] | undefined => {
  const done = new Set<string>();
  const visit = (name: string, path: readonly string[]): readonly string[] | undefined => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
    if (done.has(name)) return undefined;
    const resolved = owned.get(name);
    if (resolved?.field.kind !== 'computed') return undefined;
    for (const dependency of resolved.field.dependencies) {
      const cycle = visit(dependency, [...path, name]);
      if (cycle) return cycle;
    }
    done.add(name);
    return undefined;
  };
  for (const name of owned.keys()) {
    const cycle = visit(name, []);
    if (cycle) return cycle;
  }
  return undefined;
};

const rejectCycle = (
  owner: string,
  owned: ReadonlyMap<string, Resolved>,
  cycle: readonly string[],
): Outcome<never> => {
  const first = owned.get(cycle[0] ?? '');
  const origin = first ? `${first.binding.resolver}.${first.binding.method}: ` : '';
  return rejected(
    `${origin}dependency cycle ${cycle.map((name) => `${owner}.${name}`).join(' -> ')}`,
  );
};

const checkDependencies = (
  operations: readonly ModelOperation[],
  models: Models,
  definitions: Definitions,
  fields: Fields,
): Outcome<null> => {
  for (const operation of operations) {
    if (operation.kind === 'provider' || operation.kind === 'query') continue;
    const owner = nameOf(models, operation.parent.ref.model);
    const sources = checkDependencySources(operation, owner, definitions, fields);
    if (sources.kind === 'rejected') return sources;
  }
  for (const [owner, owned] of fields) {
    const cycle = findCycle(owned);
    if (cycle) return rejectCycle(owner, owned, cycle);
  }
  return ok(null);
};

/** Every declared property is resolved: supplied by the provider or by a field method. */
const checkComplete = (models: Models, definitions: Definitions, fields: Fields): Outcome<null> => {
  for (const [type, { declaration, origin }] of models) {
    const names = (definitions.get(type)?.properties ?? []).map(({ name }) => name);
    const resolved = fields.get(declaration.name);
    const missing = [...declaration.properties.keys()].find(
      (name) => !names.includes(name) && !resolved?.has(name),
    );
    if (missing !== undefined)
      return at(
        origin,
        `${declaration.name}.${missing} has no resolver; supply it from @ResolveMultiField or resolve it with @ResolveField / @Relation`,
      );
  }
  return ok(null);
};

const namedDefinitions = (
  models: Models,
  definitions: Definitions,
): ReadonlyMap<string, GraphqlModelDefinition> => {
  const named = new Map<string, GraphqlModelDefinition>();
  for (const [type, definition] of definitions) named.set(nameOf(models, type), definition);
  return named;
};

/**
 * Combines the operations of all resolvers so that every discovered model and property
 * has exactly one owner and valid GraphQL types.
 * @throws {Error} from graphql-model-ownership.lib.ts:defineModels
 * @throws {Error} from graphql-model-ownership.lib.ts:collectFields
 */
export const resolveOwnership = async (
  operations: readonly ModelOperation[],
  models: Models,
  reader: ModelTypeReader,
  outputCtx: TsOutputContext,
): Promise<Outcome<ModelContract>> => {
  const providers = collectProviders(operations, models);
  if (providers.kind === 'rejected') return providers;
  const modelTypes = new Set(models.keys());
  const definitions = await defineModels(models, providers.value, modelTypes, reader, outputCtx);
  if (definitions.kind === 'rejected') return definitions;
  const fields = await collectFields(
    operations,
    models,
    definitions.value,
    modelTypes,
    reader,
    outputCtx,
  );
  if (fields.kind === 'rejected') return fields;
  const deps = checkDependencies(operations, models, definitions.value, fields.value);
  if (deps.kind === 'rejected') return deps;
  const complete = checkComplete(models, definitions.value, fields.value);
  if (complete.kind === 'rejected') return complete;
  return ok({ models: namedDefinitions(models, definitions.value), fields: fields.value });
};
