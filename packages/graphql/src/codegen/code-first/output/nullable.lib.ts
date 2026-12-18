import type { GraphqlNullableOutput, GraphqlOutput } from './output.types';

/** Adds accepted nullish values without ever nesting one nullable inside another. */
export const acceptNullish = (
  type: GraphqlOutput,
  accepts: GraphqlNullableOutput['accepts'],
): GraphqlOutput => {
  if (type.kind !== 'nullable') return { kind: 'nullable', accepts, inner: type };
  return type.accepts === accepts ? type : { ...type, accepts: 'both' };
};

export const nullishAccepts = (
  nullable: boolean,
  undefinable: boolean,
): GraphqlNullableOutput['accepts'] | undefined => {
  if (nullable) return undefinable ? 'both' : 'null';
  return undefinable ? 'undefined' : undefined;
};
