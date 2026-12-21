import type { TypeReader } from '../../../read/main';
import type { GraphqlModelFields, GraphqlModels } from '../../../runtime/model.types';
import type { ValidatedModelGraph } from '../../../runtime/model-contract/main';
import { validateModelGraph } from '../../../runtime/model-contract/main';
import { registerModel } from '../output/codegen';
import type { ResolverInput } from '../resolver.types';
import type { ModelPlan } from './declaration/main';
import { readModelDeclaration, readModelDefinition } from './declaration/main';
import type { ModelOperation } from './operation/main';
import { readModelOperation } from './operation/main';
import { resolveOwnership } from './ownership.lib';

/** @throws {Error} from codegen.ts:fail */
function fail(reason: string): never {
  throw new Error(reason);
}

/** @throws {Error} from codegen.ts:fail */
const modelOperations = (input: ResolverInput): readonly ModelOperation[] =>
  input.modelMethods.map((method) => {
    const operation = readModelOperation(method, input);
    if (operation.kind === 'rejected')
      return fail(`${method.resolver}.${method.name}: ${operation.reason}`);
    return operation.value;
  });

/** @throws {Error} from codegen.ts:fail */
const validated = (models: GraphqlModels, fields: GraphqlModelFields): ValidatedModelGraph => {
  const graph = validateModelGraph(models, fields);
  return graph.kind === 'ok' ? graph.value : fail(graph.reason);
};

/** @throws {Error} */
const identityPlan = (target: import('typescript').Type, reader: TypeReader): ModelPlan => {
  const declaration = readModelDeclaration(target, reader);
  if (declaration.kind === 'rejected') fail(declaration.reason);
  return { declaration: declaration.value, providers: [], relations: new Set() };
};

/**
 * Validates model resolvers against the model types they reference and produces the single
 * representation that both SDL rendering and the runtime manifest consume.
 *
 * @throws {Error} from codegen.ts:fail
 */
export const analyzeGraphqlModels = (
  inputs: readonly ResolverInput[],
  typeCtx: import('../output/codegen').GraphqlTypeContext,
): ValidatedModelGraph => {
  const operations = inputs.flatMap(modelOperations);
  const [first] = inputs;
  if (!first) return validated({}, {});
  const contract = resolveOwnership(operations, first);
  if (contract.kind === 'rejected') fail(contract.reason);
  const { models, fields } = contract.value;
  for (const [name, plan] of models) registerModel(typeCtx, plan.declaration.type, name);
  const definitions = new Map<string, GraphqlModels[string]>();
  // Reading a model property can discover another ModelRef. Map iteration visits new targets once.
  for (const [target, name] of typeCtx.modelReferences) {
    const plan = models.get(name) ?? identityPlan(target, first);
    const definition = readModelDefinition(plan, first, typeCtx);
    if (definition.kind === 'rejected') fail(definition.reason);
    definitions.set(name, definition.value);
  }
  return validated(
    Object.fromEntries(definitions),
    Object.fromEntries([...fields].map(([name, owned]) => [name, Object.fromEntries(owned)])),
  );
};
