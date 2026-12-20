export const isPrototypeKey = (key: string): boolean =>
  Object.getOwnPropertyDescriptor(Object.prototype, key) !== undefined;
