import type { GqlOutput } from '../../index';
import type { CentsScalar } from './return-type-scalar-barrel';

export type Shipping = {
  readonly fee: GqlOutput<typeof CentsScalar>;
};
