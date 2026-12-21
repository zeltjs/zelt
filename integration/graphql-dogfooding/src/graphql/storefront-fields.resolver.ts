import { inject } from '@zeltjs/core';
import { ResolveField, Resolver } from '@zeltjs/graphql';
import type { CartPublicItems } from '../cart/cart.types';
import { CatalogService } from '../catalog/catalog.service';
import type { ProductPublic } from '../catalog/catalog.types';

@Resolver()
export class StorefrontFieldsResolver {
  constructor(private readonly catalogService = inject(CatalogService)) {}

  @ResolveField()
  product(parent: CartPublicItems): ProductPublic {
    return this.catalogService.requireProduct(parent.productId);
  }
}
