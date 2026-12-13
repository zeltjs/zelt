import type * as Graphql from '../../index';
import { gqlScalar } from '../../index';

export const SecondsScalar = gqlScalar<number>('Seconds', {
  serialize: (value) => String(value),
});
export type Seconds = Graphql.GqlOutput<typeof SecondsScalar>;

export type GqlOutput<T> = T;
