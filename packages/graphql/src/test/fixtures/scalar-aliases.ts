import type { GqlOutput } from '../../index';
import { gqlScalar } from '../../index';

export const SecondsScalar = gqlScalar<number>('Seconds', {
  serialize: (value) => String(value),
});
export type Output<T> = GqlOutput<T>;
export type Times<T> = readonly (Output<T> | null)[] | null;
export type Seconds = Output<typeof SecondsScalar>;
