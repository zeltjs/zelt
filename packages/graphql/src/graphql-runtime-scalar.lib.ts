import type { GraphQLSchema } from 'graphql';
import { GraphQLScalarType, isSpecifiedScalarType } from 'graphql';
import type { AnyGqlScalar } from './gql-scalar.lib';
import { indexGqlScalars } from './gql-scalar.lib';
import type { GeneratedGraphqlRuntime } from './graphql-runtime-manifest.lib';

const attachScalarCodec = (type: GraphQLScalarType, scalar: AnyGqlScalar): void => {
  const { serialize, parseValue } = scalar.codec;
  if (typeof serialize === 'function') {
    const fn = (value: unknown): unknown => Reflect.apply(serialize, scalar.codec, [value]);
    type.serialize = fn;
    type.coerceOutputValue = fn;
  }
  if (typeof parseValue === 'function') {
    const fn = (value: unknown): unknown => Reflect.apply(parseValue, scalar.codec, [value]);
    type.parseValue = fn;
    type.coerceInputValue = fn;
  }
};

/** @throws {Error} */
const validateManifestScalars = (
  schema: GraphQLSchema,
  names: readonly string[],
  registered: ReadonlyMap<string, AnyGqlScalar>,
): void => {
  for (const name of names) {
    if (!registered.has(name)) {
      throw new Error(
        `GraphQL scalar ${name} is in the schema and is not registered. Add the scalar to the endpoint: graphql({ scalars: [...] }).`,
      );
    }
    const type = schema.getType(name);
    if (!(type instanceof GraphQLScalarType) || isSpecifiedScalarType(type)) {
      throw new Error(
        `GraphQL runtime manifest scalar "${name}" is not declared as a custom scalar in schemaSdl`,
      );
    }
  }
};

/** @throws {Error} */
export const attachScalarSerializers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  scalars: readonly AnyGqlScalar[],
): void => {
  const registered = indexGqlScalars(scalars);
  validateManifestScalars(schema, runtime.scalarNames ?? [], registered);

  for (const type of Object.values(schema.getTypeMap())) {
    if (!(type instanceof GraphQLScalarType) || isSpecifiedScalarType(type)) continue;
    if (type.name.startsWith('__')) continue;
    const scalar = registered.get(type.name);
    if (!scalar) {
      throw new Error(
        `GraphQL scalar ${type.name} is declared in the schema and is not registered. Add the scalar to the endpoint: graphql({ scalars: [...] }).`,
      );
    }
    attachScalarCodec(type, scalar);
  }
};
