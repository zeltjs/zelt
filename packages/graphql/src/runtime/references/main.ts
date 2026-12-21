import type { GraphQLNamedType, GraphQLSchema } from 'graphql';
import { getNamedType, isObjectType } from 'graphql';
import type { ValidatedModelGraph } from '../model-contract/main';

export type ReferenceTypes = Readonly<Record<string, string>>;

export const isModelType = (
  models: ValidatedModelGraph['models'],
  type: GraphQLNamedType,
): boolean => Object.getOwnPropertyDescriptor(models, type.name) !== undefined;

// Model properties and relations already carry their declarations in the model graph.
const referenceTypes = (schema: GraphQLSchema, graph: ValidatedModelGraph): ReferenceTypes => {
  const references = new Map<string, string>();
  for (const owner of Object.values(schema.getTypeMap())) {
    if (!isObjectType(owner) || isModelType(graph.models, owner)) continue;
    for (const field of Object.values(owner.getFields())) {
      if (isModelType(graph.models, getNamedType(field.type)))
        references.set(`${owner.name}.${field.name}`, String(field.type));
    }
  }
  return Object.fromEntries(references);
};

export const parseReferenceTypes = (value: unknown): ReferenceTypes | undefined => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = new Map<string, string>();
  for (const [key, type] of Object.entries(value)) {
    if (typeof type !== 'string') return undefined;
    entries.set(key, type);
  }
  return Object.fromEntries(entries);
};

/** @throws {Error} */
export const validateReferenceTypes = (
  schema: GraphQLSchema,
  graph: ValidatedModelGraph,
  expected: ReferenceTypes = {},
): void => {
  const actual = referenceTypes(schema, graph);
  for (const key of new Set([...Object.keys(actual), ...Object.keys(expected)])) {
    if (expected[key] !== actual[key]) throw new Error(`GraphQL reference type mismatch: ${key}`);
  }
};
