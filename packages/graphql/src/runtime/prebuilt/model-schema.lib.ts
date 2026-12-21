import type { GraphQLSchema } from 'graphql';
import { GraphQLObjectType, getNamedType } from 'graphql';
import { renderGraphqlModelProperty, renderGraphqlModelResult } from '../model.types';
import type { ValidatedModel, ValidatedModelGraph } from '../model-contract/main';
import { isModelType } from '../references/main';
import { matchesOutputType } from '../value/main';

/** @throws {Error} from model-schema.lib.ts:validateModelFields */
const validateModelFields = (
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
  for (const [field, definition] of Object.entries(fields)) {
    if (definition.args.length)
      throw new Error(`GraphQL model field ${name}.${field} cannot have arguments`);
    if (!allowed.has(field)) throw new Error(`Unexpected GraphQL model field: ${name}.${field}`);
  }
};

/**
 * @throws {Error} from model-schema.lib.ts:validateGraphqlModelSchema
 */
export const validateGraphqlModelSchema = (
  { models }: ValidatedModelGraph,
  schema: GraphQLSchema,
): void => {
  for (const [name, model] of Object.entries(models)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType))
      throw new Error(`GraphQL model type missing: ${name}`);
    const fields = type.getFields();
    validateModelFields(name, model, fields);
    validateRelations(name, model, fields);
    for (const property of model.properties.filter((p) => p.visibility === 'public')) {
      const field = fields[property.name];
      if (!field) throw new Error(`GraphQL model source field missing: ${name}.${property.name}`);
      if (
        String(field.type) !== renderGraphqlModelProperty(property) ||
        !matchesOutputType(
          property.value,
          field.type,
          isModelType(models, getNamedType(field.type)),
        )
      ) {
        throw new Error(`GraphQL model source type mismatch: ${name}.${property.name}`);
      }
    }
  }
};

/** @throws {Error} */
const validateRelations = (
  name: string,
  model: ValidatedModel,
  fields: ReturnType<GraphQLObjectType['getFields']>,
) => {
  for (const [field, source] of model.sources) {
    if (source.kind !== 'relation') continue;
    const schemaField = fields[field];
    if (!schemaField) throw new Error(`GraphQL model reference field missing: ${name}.${field}`);
    const { target, shape } = source.relation;
    if (String(schemaField.type) !== renderGraphqlModelResult(target, shape))
      throw new Error(`GraphQL model reference type mismatch: ${name}.${field}`);
  }
};
