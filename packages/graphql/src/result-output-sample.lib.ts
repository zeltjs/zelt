import type { GqlOutput } from './gql-scalar.lib';
import { gqlScalar } from './gql-scalar.lib';

type Money = { readonly cents: number };

export const CentsScalar = gqlScalar<Money>('Cents', { serialize: (money) => money.cents });
export const DollarsScalar = gqlScalar<Money>('Dollars', {
  serialize: (money) => money.cents / 100,
});
export type Price = { readonly amount: GqlOutput<typeof CentsScalar> };
