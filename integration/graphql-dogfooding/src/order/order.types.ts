export type OrderStatus = 'draft' | 'confirmed' | 'cancelled';

export type OrderPublicItems = {
  readonly productId: string;
  readonly quantity: number;
  readonly unitPriceCents: number;
  readonly lineTotalCents: number;
};

export type OrderPublic = {
  __typename: 'OrderPublic';
  readonly id: string;
  readonly status: OrderStatus;
  readonly itemCount: number;
  readonly totalCents: number;
  readonly items: readonly OrderPublicItems[];
};

export type EmptyCart = {
  __typename: 'EmptyCart';
  readonly code: 'CART_EMPTY';
};

export type CheckoutCartResult = OrderPublic | EmptyCart;
