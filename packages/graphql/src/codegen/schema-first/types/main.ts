import { readOperationSchema } from '../../../runtime/root-operations/main';

const reservedNames = new Set(
  'arguments await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield'.split(
    ' ',
  ),
);

/** @throws {Error} */
export const readHelperSchema = (sdl: string) => {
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
