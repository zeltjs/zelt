import type { GraphQLObjectType } from 'graphql';
import { isIntrospectionType, isObjectType } from 'graphql';
import { readOperationSchema } from '../../../runtime/root-operations/main';

const reservedNames = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
);

const reservedTypeNames = new Set([
  ...reservedNames,
  'any',
  'as',
  'bigint',
  'boolean',
  'never',
  'number',
  'object',
  'string',
  'symbol',
  'undefined',
  'unknown',
]);

/** @throws {Error} */
const checkNamespaces = (root: GraphQLObjectType) => {
  for (const field of Object.keys(root.getFields())) {
    // TypeScript initializes a namespace from any existing value, including inherited methods.
    if (
      reservedNames.has(field) ||
      Object.getOwnPropertyDescriptor(Object.prototype, field) !== undefined
    )
      throw new Error(
        `Schema-first cannot generate a TypeScript namespace for ${root.name}.${field}`,
      );
  }
};

/** @throws {Error} */
export const readHelperSchema = (sdl: string) => {
  const schema = readOperationSchema(sdl);
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isObjectType(type) || isIntrospectionType(type)) continue;
    if (type === schema.getQueryType() || type === schema.getMutationType()) checkNamespaces(type);
    else if (reservedTypeNames.has(type.name))
      throw new Error(`Schema-first cannot generate a TypeScript type for ${type.name}`);
  }
  return schema;
};
