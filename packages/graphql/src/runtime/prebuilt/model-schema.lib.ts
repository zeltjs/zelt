import type { GraphQLSchema } from 'graphql';
import { GraphQLObjectType } from 'graphql';
import type { GraphqlModelBinding, GraphqlModelFields } from '../model.types';
import { renderGraphqlModelProperty, renderGraphqlModelResult } from '../model.types';
import type { ValidatedModel, ValidatedModelGraph } from '../model-contract/main';

type ModelRuntime = {
  readonly graph: ValidatedModelGraph;
  readonly bindings: Readonly<Record<string, Readonly<Record<string, GraphqlModelBinding>>>>;
};

/** @throws {Error} from model-schema.lib.ts:validateModelFieldNames */
const validateModelFieldNames = (
  name: string,
  model: ValidatedModel,
  modelFields: GraphqlModelFields,
  fields: ReturnType<GraphQLObjectType['getFields']>,
): void => {
  const allowed = new Set([
    ...model.properties
      .filter((property) => property.visibility === 'public')
      .map((property) => property.name),
    ...Object.keys(modelFields[name] ?? {}),
  ]);
  for (const field of Object.keys(fields)) {
    if (!allowed.has(field)) throw new Error(`Unexpected GraphQL model field: ${name}.${field}`);
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateSources
 */
const validateSources = (
  models: ValidatedModelGraph['models'],
  modelFields: GraphqlModelFields,
  schema: GraphQLSchema,
): void => {
  for (const [name, model] of Object.entries(models)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType))
      throw new Error(`GraphQL model type missing: ${name}`);
    const fields = type.getFields();
    validateModelFieldNames(name, model, modelFields, fields);
    for (const property of model.properties) {
      if (property.visibility === 'private') continue;
      const field = fields[property.name];
      if (!field) throw new Error(`GraphQL model source field missing: ${name}.${property.name}`);
      if (String(field.type) !== renderGraphqlModelProperty(property)) {
        throw new Error(`GraphQL model source type mismatch: ${name}.${property.name}`);
      }
    }
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateFieldBindings
 */
const validateFieldBindings = (
  name: string,
  definitions: GraphqlModelFields[string],
  schemaFields: ReturnType<GraphQLObjectType['getFields']>,
  bindings: Readonly<Record<string, GraphqlModelBinding>>,
): void => {
  for (const [field, definition] of Object.entries(definitions)) {
    const schemaField = schemaFields[field];
    if (!schemaField || !bindings[field])
      throw new Error(`GraphQL model field binding missing: ${name}.${field}`);
    const expected = renderGraphqlModelResult(definition.target, definition.shape);
    if (String(schemaField.type) !== expected) {
      throw new Error(`GraphQL model reference type mismatch: ${name}.${field}`);
    }
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateBindings
 */
const validateBindings = (runtime: ModelRuntime, schema: GraphQLSchema): void => {
  for (const [name, definitions] of Object.entries(runtime.graph.modelFields)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType))
      throw new Error(`GraphQL model type missing: ${name}`);
    const schemaFields = type.getFields();
    const bindings = runtime.bindings[name] ?? {};
    validateFieldBindings(name, definitions, schemaFields, bindings);
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateGraphqlModelSchema
 */
export const validateGraphqlModelSchema = (runtime: ModelRuntime, schema: GraphQLSchema): void => {
  validateSources(runtime.graph.models, runtime.graph.modelFields, schema);
  validateBindings(runtime, schema);
};
