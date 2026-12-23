type Transform = (raw: unknown, original: unknown) => unknown;

export const isObject = (value: unknown) => typeof value === 'object' && value !== null;

const readOriginal = (holder: unknown, key: string, raw: unknown): unknown => {
  if (!isObject(holder)) return raw;
  try {
    return Reflect.get(holder, key);
  } catch {
    return raw;
  }
};

export const safeStringify = (value: unknown, transform?: Transform): string => {
  const seen = new WeakSet<object>();
  return JSON.stringify(value, function (this: unknown, key: string, raw: unknown) {
    // JSON.stringify calls toJSON before the replacer. A fresh result can still reference its source.
    const original = readOriginal(this, key, raw);
    const result = transform ? transform(raw, original) : raw;
    if (typeof result === 'bigint') return result.toString();
    if (isObject(result)) {
      if (seen.has(result)) return '[Circular]';
      if (isObject(original)) {
        if (seen.has(original)) return '[Circular]';
        seen.add(original);
      }
      seen.add(result);
    }
    return result;
  });
};
