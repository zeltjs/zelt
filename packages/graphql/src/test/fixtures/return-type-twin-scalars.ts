import { gqlScalar } from '../../index';

// The same name and the same value type as the scalar of return-type-scalar.ts.
export const SkuScalar = gqlScalar('Sku', {
  serialize: (value: string) => `twin:${value}`,
});
