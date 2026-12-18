export const MODEL_REF_MARKER = '__zeltGraphqlModelRef';

/** The marker keeps the model type available to codegen while resolvers return only its ID. */
export type ModelRef<T extends { readonly id: string }> = {
  readonly id: T['id'];
  readonly [MODEL_REF_MARKER]?: T;
};
