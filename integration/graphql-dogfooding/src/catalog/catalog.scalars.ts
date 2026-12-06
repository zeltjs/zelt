import type { GqlOutput } from '@zeltjs/graphql';
import { gqlScalar } from '@zeltjs/graphql';

export const ProductIdScalar = gqlScalar('ProductId', {
  serialize: (value: string) => value,
});

export type ProductId = GqlOutput<typeof ProductIdScalar>;
