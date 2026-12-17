import type {
  GraphqlModelBinding,
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelProperty,
  GraphqlProvider,
} from '../../../runtime/model.types';
import type { ModelDeclaration } from './declaration/main';
import { isScalarId, readModelDeclaration, readModelProperty } from './declaration/main';
import type { ModelOperation } from './operation/main';
import type { ModelMethod } from './resolver.types';
import type { ModelTypeReader } from './typescript/main';
import type { Result } from './typescript/read.types';
import { andThen, ok, rejected } from './typescript/read.types';

type Type = import('typescript').Type;

type Resolved = { readonly field: GraphqlModelField; readonly binding: GraphqlModelBinding };

/** Every model with its definition, and every GraphQL field with the method resolving it. */
export type ModelContract = {
  readonly models: ReadonlyMap<string, GraphqlModelDefinition>;
  readonly fields: ReadonlyMap<string, ReadonlyMap<string, Resolved>>;
};

type Model = { readonly declaration: ModelDeclaration; readonly origin: ModelMethod };
type Models = ReadonlyMap<Type, Model>;
type Provider = Extract<ModelOperation, { kind: 'provider' }>;
type FieldOperation = Exclude<ModelOperation, Provider>;

type Fields = Map<string, Map<string, Resolved>>;

const at = (method: ModelMethod, reason: string): Result<never> =>
  rejected(`${method.resolver}.${method.name}: ${reason}`);

const nameOf = (models: Models, type: Type): string => models.get(type)?.declaration.name ?? '';

const referencedModels = (operation: ModelOperation): readonly Type[] => {
  if (operation.kind === 'query') return [operation.reference.model];
  if (operation.kind === 'relation') return [operation.parent.ref.model, operation.target];
  return [operation.parent.ref.model];
};

/** Model types become GraphQL types under their own name, so names must be unique. */
const collectModels = (
  operations: readonly ModelOperation[],
  reader: ModelTypeReader,
): Result<Models> => {
  const models = new Map<Type, Model>();
  const names = new Set<string>();
  for (const operation of operations) {
    for (const type of referencedModels(operation)) {
      // A self relation references its own model as parent and target.
      if (models.has(type)) continue;
      const declaration = readModelDeclaration(type, reader);
      if (declaration.kind === 'rejected') return at(operation.method, declaration.reason);
      const { name } = declaration.value;
      if (names.has(name))
        return at(operation.method, `another model type is already named ${name}`);
      names.add(name);
      models.set(type, { declaration: declaration.value, origin: operation.method });
    }
  }
  return ok(models);
};

/** The properties a reference is hydrated with; they always include a scalar id. */
const hydratedProperties = (
  model: Model,
  method: ModelMethod,
  keys: readonly string[],
  reader: ModelTypeReader,
): Result<readonly GraphqlModelProperty[]> => {
  const properties: GraphqlModelProperty[] = [];
  for (const key of keys) {
    const property = readModelProperty(model.declaration, key, reader);
    if (property.kind === 'rejected') return at(method, property.reason);
    properties.push(property.value);
  }
  if (!properties.some(isScalarId))
    return at(method, `model ${model.declaration.name} requires a non-null scalar id`);
  return ok(properties);
};

/** The GraphQL field an operation resolves and the type that owns it. */
const fieldOf = (
  operation: FieldOperation,
  models: Models,
): { readonly owner: string; readonly field: GraphqlModelField } => {
  if (operation.kind === 'query') {
    const { model, shape } = operation.reference;
    return { owner: 'Query', field: { kind: 'query', target: nameOf(models, model), shape } };
  }
  const owner = nameOf(models, operation.parent.ref.model);
  const mode = operation.parent.batch ? 'batch' : 'single';
  const dependencies = [...operation.parent.ref.keys];
  const target = nameOf(models, operation.target);
  return { owner, field: { kind: 'relation', target, shape: operation.shape, dependencies, mode } };
};

const bindingOf = ({ resolver, name }: ModelMethod): GraphqlModelBinding => ({
  resolver,
  method: name,
});

const validateDependencies = (
  model: Model,
  sources: ReadonlyMap<string, Provider>,
  relations: ReadonlyMap<string, Resolved>,
): Result<null> => {
  const owner = model.declaration.name;
  const done = new Set(['id']);
  const visit = (key: string, path: readonly string[], method: ModelMethod): Result<null> => {
    if (done.has(key)) return ok(null);
    if (relations.has(key))
      return at(
        method,
        `dependency ${key} is a relation; depend on the properties ${owner}.${key} is resolved from`,
      );
    const source = sources.get(key);
    if (!source)
      return at(method, `unknown source dependency ${key}: ${owner} does not supply or resolve it`);
    if (path.includes(key))
      return at(
        method,
        `dependency cycle ${[...path.slice(path.indexOf(key)), key].map((k) => `${owner}.${k}`).join(' -> ')}`,
      );
    for (const dep of source.parent.ref.keys) {
      const checked = visit(dep, [...path, key], source.method);
      if (checked.kind === 'rejected') return checked;
    }
    done.add(key);
    return ok(null);
  };
  for (const key of sources.keys()) {
    const result = visit(key, [], model.origin);
    if (result.kind === 'rejected') return result;
  }
  return validateRelations(sources, relations);
};
const validateRelations = (
  sources: ReadonlyMap<string, Provider>,
  relations: ReadonlyMap<string, Resolved>,
): Result<null> => {
  for (const { field, binding } of relations.values()) {
    if (field.kind !== 'relation') continue;
    for (const dep of field.dependencies) {
      if (dep === 'id' || sources.has(dep)) continue;
      const reason = relations.has(dep)
        ? `dependency ${dep} is a relation`
        : `unknown source dependency ${dep}`;
      return rejected(`${binding.resolver}.${binding.method}: ${reason}`);
    }
  }
  return ok(null);
};

const collectSources = (
  name: string,
  providers: readonly Provider[],
  relations: ReadonlyMap<string, Resolved>,
): Result<{ sources: ReadonlyMap<string, Provider>; groups: readonly GraphqlProvider[] }> => {
  const sources = new Map<string, Provider>();
  const groups = providers.map(
    ({ method, parent, supplies }): GraphqlProvider => ({
      provider: bindingOf(method),
      dependencies: parent.ref.keys,
      mode: parent.batch ? 'batch' : 'single',
      outputs: supplies.filter((key) => key !== 'id'),
    }),
  );
  for (const operation of providers) {
    for (const key of operation.supplies) {
      if (key === 'id') continue;
      if (sources.has(key) || relations.has(key))
        return at(operation.method, `duplicate field ${name}.${key}`);
      sources.set(key, operation);
    }
  }
  return ok({ sources, groups });
};

const defineModel = (
  model: Model,
  providers: readonly Provider[],
  relations: ReadonlyMap<string, Resolved>,
  reader: ModelTypeReader,
): Result<GraphqlModelDefinition> => {
  const { name, properties } = model.declaration;
  const collected = collectSources(name, providers, relations);
  if (collected.kind === 'rejected') return collected;
  const { sources, groups } = collected.value;
  const checked = validateDependencies(model, sources, relations);
  if (checked.kind === 'rejected') return checked;
  const hydrated = hydratedProperties(model, model.origin, ['id', ...sources.keys()], reader);
  if (hydrated.kind === 'rejected') return hydrated;
  const missing = [...properties.keys()].find(
    (key) => key !== 'id' && !sources.has(key) && !relations.has(key),
  );
  if (missing !== undefined)
    return at(
      model.origin,
      `${name}.${missing} has no resolver; supply it from @ResolveMultiField or @Relation`,
    );
  const props = hydrated.value;
  return ok(
    groups.length === 0
      ? { kind: 'identity', properties: props }
      : { kind: 'grouped', properties: props, providers: groups },
  );
};

const groupOperations = (
  operations: readonly ModelOperation[],
  models: Models,
): Result<{ fields: Fields; providers: ReadonlyMap<Type, Provider[]> }> => {
  const fields: Fields = new Map();
  const providers = new Map<Type, Provider[]>();
  for (const operation of operations) {
    if (operation.kind === 'provider') {
      const key = operation.parent.ref.model;
      providers.set(key, [...(providers.get(key) ?? []), operation]);
      continue;
    }
    const { method } = operation;
    const { owner, field } = fieldOf(operation, models);
    const owned = fields.get(owner) ?? new Map<string, Resolved>();
    if (owned.has(method.fieldName))
      return at(method, `duplicate field ${owner}.${method.fieldName}`);
    owned.set(method.fieldName, { field, binding: bindingOf(method) });
    fields.set(owner, owned);
  }
  return ok({ fields, providers });
};
export const resolveOwnership = (
  operations: readonly ModelOperation[],
  reader: ModelTypeReader,
): Result<ModelContract> =>
  andThen(collectModels(operations, reader), (models) => {
    const grouped = groupOperations(operations, models);
    if (grouped.kind === 'rejected') return grouped;
    const { fields, providers } = grouped.value;
    const definitions = new Map<string, GraphqlModelDefinition>();
    for (const [type, model] of models) {
      const name = model.declaration.name;
      const result = defineModel(
        model,
        providers.get(type) ?? [],
        fields.get(name) ?? new Map(),
        reader,
      );
      if (result.kind === 'rejected') return result;
      definitions.set(name, result.value);
    }
    return ok({ models: definitions, fields });
  });
