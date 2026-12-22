const MAX_ERROR_DEPTH = 5;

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
  readonly errors?: readonly unknown[];
};

const formatNested = (value: unknown, seen: Set<Error>, depth: number): unknown =>
  value instanceof Error ? formatError(value, seen, depth) : value;

const formatError = (error: Error, seen: Set<Error>, depth: number): SerializedError | string => {
  if (seen.has(error)) return '[Circular]';
  if (depth >= MAX_ERROR_DEPTH) return '[MaxDepth]';

  seen.add(error);
  const name = readSafe(() => String(error.name), 'Error');
  const message = readSafe(() => String(error.message), '');
  const stack = readSafe(
    () => (typeof error.stack === 'string' ? error.stack : undefined),
    undefined,
  );
  const cause = readSafe((): unknown => error.cause, undefined);
  const aggregateErrors =
    error instanceof AggregateError
      ? readSafe(() => (Array.isArray(error.errors) ? error.errors : undefined), undefined)
      : undefined;

  return {
    name,
    message,
    ...(stack !== undefined ? { stack } : {}),
    ...(cause !== undefined ? { cause: formatNested(cause, seen, depth + 1) } : {}),
    ...(aggregateErrors !== undefined
      ? { errors: aggregateErrors.map((item) => formatNested(item, seen, depth + 1)) }
      : {}),
  };
};

// Default formatter policy: project Error instances to fixed standard fields only,
// never spreading arbitrary enumerable properties (e.g. HTTP client configs or sockets).
export const formatErrorValue = (value: unknown): unknown => {
  if (!(value instanceof Error)) return value;
  return formatError(value, new Set<Error>(), 0);
};
