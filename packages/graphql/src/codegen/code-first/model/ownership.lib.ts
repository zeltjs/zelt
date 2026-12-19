import type {
  GraphqlModelBinding,
  GraphqlModelField,
  GraphqlProvider,
} from '../../../runtime/model.types';
import type { ModelDeclaration, ModelPlan } from './declaration/main';
import { readModelDeclaration } from './declaration/main';
import type { ModelOperation } from './operation/main';
import type { ModelMethod } from './resolver.types';
import type { ModelTypeReader } from './typescript/main';
import type { Result } from './typescript/read.types';
import { andThen, ok, rejected } from './typescript/read.types';

type Type = import('typescript').Type;

type Resolved = { readonly field: GraphqlModelField; readonly binding: GraphqlModelBinding };

/** Every model with its definition, and every GraphQL field with the method resolving it. */
export type ModelPlans = {
  readonly models: ReadonlyMap<string, ModelPlan>;
  readonly fields: ReadonlyMap<string, ReadonlyMap<string, Resolved>>;
};

type Models = ReadonlyMap<Type, ModelDeclaration>;
type Provider = Extract<ModelOperation, { kind: 'provider' }>;
type FieldOperation = Exclude<ModelOperation, Provider>;

type Fields = Map<string, Map<string, Resolved>>;

const at = (method: ModelMethod, reason: string): Result<never> =>
  rejected(`${method.resolver}.${method.name}: ${reason}`);

const nameOf = (models: Models, type: Type): string => models.get(type)?.name ?? '';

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
  const models = new Map<Type, ModelDeclaration>();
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
      models.set(type, declaration.value);
    }
  }
  return ok(models);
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
    owned.set(method.fieldName, { field, binding: method.invocation });
    fields.set(owner, owned);
  }
  return ok({ fields, providers });
};
export const resolveOwnership = (
  operations: readonly ModelOperation[],
  reader: ModelTypeReader,
): Result<ModelPlans> =>
  andThen(collectModels(operations, reader), (models) => {
    const grouped = groupOperations(operations, models);
    if (grouped.kind === 'rejected') return grouped;
    const { fields, providers } = grouped.value;
    const definitions = new Map<string, ModelPlan>();
    for (const [type, model] of models) {
      const groups = (providers.get(type) ?? []).map(
        ({ method, parent, supplies }): GraphqlProvider => ({
          invocation: method.invocation,
          dependencies: parent.ref.keys,
          mode: parent.batch ? 'batch' : 'single',
          outputs: supplies,
        }),
      );
      definitions.set(model.name, {
        declaration: model,
        relations: new Set(fields.get(model.name)?.keys()),
        providers: groups,
      });
    }
    return ok({ models: definitions, fields });
  });
