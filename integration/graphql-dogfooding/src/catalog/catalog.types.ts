import type { ProductId } from './catalog.scalars';

export type ProductCategory = 'lighting' | 'stationery' | 'storage';

export type ProductStatus = 'available' | 'low_stock' | 'sold_out';

export type ProductPublic = {
  readonly id: ProductId;
  readonly name: string;
  readonly description: string;
  readonly category: ProductCategory;
  readonly priceCents: number;
  readonly stock: number;
  readonly status: ProductStatus;
  readonly displayName: string;
  readonly availabilityLabel: string;
};

export type Product = Omit<ProductPublic, 'displayName' | 'availabilityLabel'>;

export type CategoryPublic = {
  readonly slug: ProductCategory;
  readonly title: string;
};

export type CatalogSearchResult = ProductPublic | CategoryPublic;
