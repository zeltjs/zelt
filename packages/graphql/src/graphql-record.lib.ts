export const readOwnEntry = <T>(
  entries: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined => {
  if (entries === undefined || Object.getOwnPropertyDescriptor(entries, key) === undefined) {
    return undefined;
  }
  return entries[key];
};

export const toObject = (value: unknown): object | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value;
};

export const readProperty = (value: object, key: string): unknown => Reflect.get(value, key);
