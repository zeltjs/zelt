import type { GqlOutput } from '../../index';
import type { CentsScalar as Cents } from './return-type-scalar';

export type User = {
  readonly id: string;
  readonly email: string;
};

export type Page<T> = {
  readonly nodes: readonly T[];
};

export type Priced = {
  readonly label: string;
  readonly amount: GqlOutput<typeof Cents>;
};
