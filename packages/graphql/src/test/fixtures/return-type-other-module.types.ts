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

// One member more than the enum of the same name it is compared with, so neither is assignable
// to the other.
export enum Level {
  Low = 'low',
  High = 'high',
  Peak = 'peak',
}
