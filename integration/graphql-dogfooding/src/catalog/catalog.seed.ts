import type { CategoryPublic, Product, ProductPublic } from './catalog.types';

export const catalogCategories: readonly CategoryPublic[] = [
  { __typename: 'CategoryPublic', slug: 'lighting', title: 'Lighting' },
  { __typename: 'CategoryPublic', slug: 'stationery', title: 'Stationery' },
  { __typename: 'CategoryPublic', slug: 'storage', title: 'Storage' },
];

const products: readonly Product[] = [
  {
    id: 'p_lamp',
    name: 'Desk Lamp',
    description: 'Dimmable task lamp for a focused desk setup.',
    category: 'lighting',
    priceCents: 12900,
    stock: 7,
    status: 'available',
  },
  {
    id: 'p_notebook',
    name: 'Notebook Set',
    description: 'Three lay-flat notebooks for planning and notes.',
    category: 'stationery',
    priceCents: 2400,
    stock: 3,
    status: 'low_stock',
  },
  {
    id: 'p_archive_box',
    name: 'Archive Box',
    description: 'Stackable document storage box.',
    category: 'storage',
    priceCents: 1800,
    stock: 0,
    status: 'sold_out',
  },
];

const toProductPublic = (product: Product): ProductPublic => {
  const category = catalogCategories.find((item) => item.slug === product.category);
  return {
    ...product,
    __typename: 'ProductPublic',
    displayName: `${product.name} - ${category?.title ?? product.category}`,
    availabilityLabel: availabilityLabel(product),
  };
};

const availabilityLabel = (product: Product): string => {
  if (product.status === 'sold_out') return 'Sold out';
  if (product.status === 'low_stock') return `Only ${product.stock} left`;
  return 'Ready to ship';
};

export const catalogProducts: readonly ProductPublic[] = products.map(toProductPublic);
