import { isObject } from './safe-stringify.lib';

const MAX_ERROR_DEPTH = 5;
const UNREADABLE = '[Unreadable]';

const readSafe = <T>(getter: () => T, fallback: T): T => {
  try {
    return getter();
  } catch {
    return fallback;
  }
};

type SerializedError = {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly cause?: unknown;
  readonly errors?: unknown;
};

type ErrorChain = {
  readonly seen: WeakSet<object>;
  readonly errorDepth: number;
};

const formatProperty = (holder: object, key: string, chain: ErrorChain): unknown =>
  readSafe(() => formatNested(Reflect.get(holder, key), key, chain), UNREADABLE);

const formatJsonValue = (value: unknown, chain: ErrorChain): unknown => {
  if (typeof value === 'function') return undefined;
  if (!isObject(value)) return value;
  if (value instanceof Error) return formatError(value, chain);
  if (chain.seen.has(value)) return '[Circular]';
  chain.seen.add(value);
  if (Array.isArray(value)) {
    const length: number = value.length;
    return Array.from({ length }, (_, index) => formatProperty(value, String(index), chain));
  }
  return Object.fromEntries(
    Object.keys(value).map((key) => [key, formatProperty(value, key, chain)]),
  );
};

const formatNested = (value: unknown, key: string, chain: ErrorChain): unknown => {
  if (!isObject(value) || value instanceof Error) return formatJsonValue(value, chain);
  if (chain.seen.has(value)) return '[Circular]';
  const toJSON: unknown = Reflect.get(value, 'toJSON');
  const raw: unknown = typeof toJSON === 'function' ? toJSON.call(value, key) : value;
  if (raw !== value && isObject(raw)) chain.seen.add(value);
  return formatJsonValue(raw, chain);
};

const formatError = (error: Error, { seen, errorDepth }: ErrorChain): SerializedError | string => {
  if (seen.has(error)) return '[Circular]';
  if (errorDepth >= MAX_ERROR_DEPTH) return '[MaxDepth]';

  seen.add(error);
  const nested = { seen, errorDepth: errorDepth + 1 };
  const name = readSafe(() => String(error.name), 'Error');
  const message = readSafe(() => String(error.message), '');
  const stack = readSafe(() => error.stack, undefined);
  const cause = formatProperty(error, 'cause', nested);
  const errors =
    error instanceof AggregateError
      ? readSafe(() => {
          const items: unknown = error.errors;
          return Array.isArray(items) ? formatNested(items, 'errors', nested) : undefined;
        }, UNREADABLE)
      : undefined;

  return {
    name,
    message,
    ...(typeof stack === 'string' ? { stack } : {}),
    ...(cause !== undefined ? { cause } : {}),
    ...(errors !== undefined ? { errors } : {}),
  };
};

// Default formatters expose only standard fields, even when an Error's toJSON includes client configs.
export const formatErrorValue = (raw: unknown, original: unknown): unknown => {
  const value = original instanceof Error ? original : raw;
  if (!(value instanceof Error)) return raw;
  return formatError(value, { seen: new WeakSet(), errorDepth: 0 });
};
