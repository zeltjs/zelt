import { isPrototypeKey } from '../names/main';
export const readOwnEntry = <T>(
  entries: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined => {
  if (entries === undefined || Object.getOwnPropertyDescriptor(entries, key) === undefined) {
    return undefined;
  }
  return entries[key];
};

// Object.prototype belongs to the source realm, which may differ from this one.
const isObjectPrototype = (owner: object): boolean => {
  if (Reflect.getPrototypeOf(owner) !== null) return false;
  const ctor: unknown = Object.getOwnPropertyDescriptor(owner, 'constructor')?.value;
  return typeof ctor === 'function' && ctor.name === 'Object' && ctor.prototype === owner;
};

// A class may supply a field through an inherited getter. Object.prototype
// itself never declares application data.
const dataDescriptor = (row: object, key: string): PropertyDescriptor | undefined => {
  let owner: object | null = row;
  while (owner && !isObjectPrototype(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor) return descriptor;
    owner = Reflect.getPrototypeOf(owner);
  }
  return undefined;
};

export const hasDataProperty = (row: object, key: string): boolean => {
  if (!isPrototypeKey(key)) return Reflect.has(row, key);
  if (Object.getOwnPropertyDescriptor(row, key)) return true;
  const descriptor = dataDescriptor(row, key);
  if (!descriptor) return false;
  // A prototype's implicit constructor identifies the class, not a model field.
  return (
    key !== 'constructor' ||
    descriptor.enumerable === true ||
    typeof descriptor.value !== 'function'
  );
};
