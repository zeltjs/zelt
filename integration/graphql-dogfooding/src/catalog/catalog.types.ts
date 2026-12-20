import type { ProductId } from './catalog.scalars';

export type ProductCategory = 'lighting' | 'stationery' | 'storage';

export type ProductStatus = 'available' | 'low_stock' | 'sold_out';

export type Product = {
  readonly id: ProductId;
  readonly name: string;
  readonly description: string;
  readonly category: ProductCategory;
  readonly priceCents: number;
  readonly stock: number;
  readonly status: ProductStatus;
};

export type ProductPublic = Product & {
  readonly __typename: 'ProductPublic';
  readonly displayName: string;
  readonly availabilityLabel: string;
};

export type CategoryPublic = {
  readonly __typename: 'CategoryPublic';
  readonly slug: ProductCategory;
  readonly title: string;
};

export type CatalogSearchResult = ProductPublic | CategoryPublic;
