import { specifiedScalarTypes } from 'graphql';

export const ROOT_TYPE_NAMES = ['Query', 'Mutation', 'Subscription'] as const;

export const reservedNames: ReadonlyMap<string, 'builtin' | 'root'> = new Map<
  string,
  'builtin' | 'root'
>([
  ...specifiedScalarTypes.map(({ name }) => [name, 'builtin'] as const),
  ...ROOT_TYPE_NAMES.map((name) => [name, 'root'] as const),
]);
export const isPublicName = (name: string): boolean =>
  !name.startsWith('__') && /^[_A-Za-z][_0-9A-Za-z]*$/.test(name);

export const isPrototypeKey = (key: string): boolean =>
  Object.getOwnPropertyDescriptor(Object.prototype, key) !== undefined;
