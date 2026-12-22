export const safeStringify = (value: unknown, transform?: (val: unknown) => unknown): string => {
  const seen = new WeakSet<WeakKey>();
  return JSON.stringify(value, (_key, raw: unknown) => {
    if (typeof raw === 'bigint') return raw.toString();
    if (typeof raw === 'object' && raw !== null) {
      if (seen.has(raw)) return '[Circular]';
      seen.add(raw);
    }
    return transform ? transform(raw) : raw;
  });
};
