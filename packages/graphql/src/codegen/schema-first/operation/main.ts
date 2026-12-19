import type { MethodInfo } from '@zeltjs/decorator-metadata/inspect';
import { readOperationDecorator } from '../../../authoring/graphql.decorator';
import { readOperationSchema } from '../../../runtime/root-operations/main';

export type RootOperation = {
  readonly kind: 'query' | 'mutation';
  readonly fieldName: string;
};

/** @throws {Error} */
export const readRootOperation = (method: MethodInfo): RootOperation | undefined => {
  if (typeof method.name !== 'string') return undefined;
  const operation = readOperationDecorator(method.name, method.props);
  if (!operation) return undefined;
  const { kind, fieldName } = operation;
  if (kind !== 'query' && kind !== 'mutation') {
    const decorator = kind.charAt(0).toUpperCase() + kind.slice(1);
    throw new Error(`Schema-first does not support @${decorator}()`);
  }
  return { kind, fieldName };
};

const reservedNames = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
);

/** @throws {Error} */
export const readSchemaFirstSchema = (sdl: string) => {
  const schema = readOperationSchema(sdl);
  for (const root of [schema.getQueryType(), schema.getMutationType()]) {
    if (!root) continue;
    for (const field of Object.keys(root.getFields())) {
      if (reservedNames.has(field))
        throw new Error(
          `Schema-first cannot generate a TypeScript namespace for ${root.name}.${field}`,
        );
    }
  }
  return schema;
};
