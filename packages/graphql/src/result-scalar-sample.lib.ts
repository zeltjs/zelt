import type { GqlOutput } from './gql-scalar.lib';
import { gqlScalar } from './gql-scalar.lib';

type MoneyValue = { readonly cents: number };

export const ResultMoneyScalar = gqlScalar<MoneyValue>('ResultMoney', {
  serialize: (value) => value.cents,
});

export type Price = { readonly amount: GqlOutput<typeof ResultMoneyScalar> };
