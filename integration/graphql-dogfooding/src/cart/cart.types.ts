import type { ProductPublic } from '../catalog/catalog.types';

export type CartItem = {
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
};

export type CartPublicItems = CartItem & {
  readonly lineTotalCents: number;
  readonly product: ProductPublic;
};

export type CartPublic = {
  readonly id: string;
  readonly items: readonly CartPublicItems[];
  readonly totalQuantity: number;
  readonly subtotalCents: number;
  readonly shippingEstimateCents: number;
  readonly grandTotalCents: number;
};
