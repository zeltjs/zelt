import { Injectable, inject } from '@zeltjs/core';

import { CartService } from '../cart/cart.service';
import { OrderStore } from './order.store';
import type { CheckoutCartResult, OrderPublic } from './order.types';

@Injectable()
export class OrderService {
  constructor(
    private readonly cartService = inject(CartService),
    private readonly store = inject(OrderStore),
  ) {}

  checkout(customerId: string): CheckoutCartResult {
    const cart = this.cartService.currentCart(customerId);
    if (cart.items.length === 0) {
      return { __typename: 'EmptyCart', code: 'CART_EMPTY' };
    }

    const order: OrderPublic = {
      __typename: 'OrderPublic',
      id: this.store.nextOrderId(),
      status: 'confirmed',
      itemCount: cart.totalQuantity,
      totalCents: cart.grandTotalCents,
      items: cart.items,
    };

    this.store.append(customerId, order);
    this.cartService.clear(customerId);
    return order;
  }

  history(customerId: string): readonly OrderPublic[] {
    return this.store.listByCustomer(customerId);
  }
}
