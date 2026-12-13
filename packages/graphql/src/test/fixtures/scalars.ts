import type { GqlOutput } from '../../index';
import { gqlScalar } from '../../index';

export const EpochMillisScalar = gqlScalar('EpochMillis', {
  serialize: (value: number) => `ms:${value}`,
});
export type EpochMillis = GqlOutput<typeof EpochMillisScalar>;

export const JsonScalar = gqlScalar('JSON', {
  serialize: (value: unknown) => ({ json: value }),
});
export type Json = GqlOutput<typeof JsonScalar>;
