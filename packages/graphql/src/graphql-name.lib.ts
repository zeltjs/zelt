const GRAPHQL_FIELD_NAME_PATTERN = /^[_A-Za-z][_0-9A-Za-z]*$/;

export const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) return -1;
  return a > b ? 1 : 0;
};

export const toPascalCase = (value: string): string => {
  const parts = value.match(/[A-Za-z0-9]+/g) ?? [];
  const joined = parts.map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`).join('');
  return joined.length > 0 ? joined : 'Value';
};

export const toGraphqlTypeName = (value: string): string => {
  const name = toPascalCase(value);
  return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
};

/**
 * Converts a TypeScript string literal to a GraphQL EnumValue identifier.
 * Returns undefined when the literal has no ASCII alphanumeric characters (e.g. "" or "---").
 */
export const toEnumValue = (value: string): string | undefined => {
  if (!/[A-Za-z0-9]/.test(value)) return undefined;
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  if (normalized.length === 0) return undefined;
  return /^[A-Z_]/.test(normalized) ? normalized : `_${normalized}`;
};

export const isValidGraphqlFieldName = (name: string): boolean =>
  !name.startsWith('__') && GRAPHQL_FIELD_NAME_PATTERN.test(name);
