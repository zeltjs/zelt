import { isIntrospectionType, isObjectType, isScalarType, isSpecifiedScalarType } from 'graphql';
import { readOperationSchema } from '../../../runtime/root-operations/main';

/** @throws {Error} */
export const readSchemaFirstSchema = (sdl: string) => {
  const schema = readOperationSchema(sdl);
  for (const type of Object.values(schema.getTypeMap())) {
    if (isIntrospectionType(type) || isObjectType(type) || isSpecifiedScalarType(type)) continue;
    const kind = isScalarType(type) ? 'custom scalar' : 'GraphQL type';
    throw new Error(`Schema-first codegen does not support ${kind} "${type.name}" yet.`);
  }
  return schema;
};
