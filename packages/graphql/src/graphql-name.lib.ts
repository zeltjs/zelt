export const toPascalParts = (value: string): string =>
  (value.match(/[A-Za-z0-9]+/g) ?? [])
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
    .join('');

export const toPascalCase = (value: string): string => {
  const joined = toPascalParts(value);
  return joined.length > 0 ? joined : 'Value';
};

export const toGraphqlTypeName = (value: string): string => {
  const name = toPascalCase(value);
  return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
};
