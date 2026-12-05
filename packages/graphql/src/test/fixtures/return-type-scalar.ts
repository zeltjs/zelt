import { gqlScalar } from '../../index';

export type CentsValue = {
  readonly cents: number;
};

export const CentsScalar = gqlScalar<CentsValue>('Cents', {
  serialize: (value) => value.cents,
});

export const OtherCentsScalar = gqlScalar<CentsValue>('Cents', {
  serialize: (value) => value.cents,
});
