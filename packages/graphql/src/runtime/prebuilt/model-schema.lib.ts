import type { GraphQLSchema } from 'graphql';
import { GraphQLObjectType } from 'graphql';
import type { GraphqlModelFields } from '../model.types';
import { renderGraphqlModelProperty, renderGraphqlModelResult } from '../model.types';
import type { ValidatedModel, ValidatedModelGraph } from '../model-contract/main';
import { matchesOutputType } from '../value/main';

/** @throws {Error} from model-schema.lib.ts:validateModelFieldNames */
const validateModelFieldNames = (
  name: string,
  model: ValidatedModel,
  fields: ReturnType<GraphQLObjectType['getFields']>,
): void => {
  const allowed = new Set([
    ...model.properties
      .filter((property) => property.visibility === 'public')
      .map((property) => property.name),
    ...[...model.sources].flatMap(([key, source]) => (source.kind === 'relation' ? [key] : [])),
  ]);
  for (const field of Object.keys(fields)) {
    if (!allowed.has(field)) throw new Error(`Unexpected GraphQL model field: ${name}.${field}`);
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateSources
 */
const validateSources = (models: ValidatedModelGraph['models'], schema: GraphQLSchema): void => {
  for (const [name, model] of Object.entries(models)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType))
      throw new Error(`GraphQL model type missing: ${name}`);
    const fields = type.getFields();
    validateModelFieldNames(name, model, fields);
    for (const property of model.properties.filter((p) => p.visibility === 'public')) {
      const field = fields[property.name];
      if (!field) throw new Error(`GraphQL model source field missing: ${name}.${property.name}`);
      if (
        String(field.type) !== renderGraphqlModelProperty(property) ||
        !matchesOutputType(property.value, field.type)
      ) {
        throw new Error(`GraphQL model source type mismatch: ${name}.${property.name}`);
      }
    }
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateReferenceFields
 */
const validateReferenceFields = (
  name: string,
  definitions: GraphqlModelFields[string],
  schemaFields: ReturnType<GraphQLObjectType['getFields']>,
): void => {
  for (const [field, definition] of Object.entries(definitions)) {
    const schemaField = schemaFields[field];
    if (!schemaField) throw new Error(`GraphQL model reference field missing: ${name}.${field}`);
    const expected = renderGraphqlModelResult(definition.target, definition.shape);
    if (String(schemaField.type) !== expected) {
      throw new Error(`GraphQL model reference type mismatch: ${name}.${field}`);
    }
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateReferences
 */
const validateReferences = (graph: ValidatedModelGraph, schema: GraphQLSchema): void => {
  for (const [name, definitions] of Object.entries(graph.modelFields)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType))
      throw new Error(`GraphQL model type missing: ${name}`);
    const schemaFields = type.getFields();
    validateReferenceFields(name, definitions, schemaFields);
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateGraphqlModelSchema
 */
export const validateGraphqlModelSchema = (
  graph: ValidatedModelGraph,
  schema: GraphQLSchema,
): void => {
  validateSources(graph.models, schema);
  validateReferences(graph, schema);
};
