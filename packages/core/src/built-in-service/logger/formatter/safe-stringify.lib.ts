export const safeStringify = (
  value: unknown,
  replace: (holder: object, key: string, value: unknown) => unknown,
): string => {
  const seen = new WeakSet<WeakKey>();
  return JSON.stringify(value, function (this: object, key, input: unknown) {
    const val = replace(this, key, input);
    if (typeof val === 'bigint') return val.toString();
    if (typeof val === 'object' && val !== null) {
      if (seen.has(val)) return '[Circular]';
      seen.add(val);
    }
    return val;
  });
};
