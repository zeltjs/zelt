import { match, P } from 'ts-pattern';
export type Invocation = {
  readonly resolver: string;
  readonly method: string;
  readonly resultMode?: 'sync' | 'async' | 'mixed';
};

export const parseInvocation = (value: unknown): Invocation | undefined =>
  match(value)
    .returnType<Invocation | undefined>()
    .with(
      {
        resolver: P.string,
        method: P.string,
        resultMode: P.optional(P.union('sync', 'async', 'mixed')),
      },
      ({ resolver, method, resultMode }) =>
        resultMode ? { resolver, method, resultMode } : { resolver, method },
    )
    .otherwise(() => undefined);

// The intrinsic recognizes promises from other realms without accessing a row's then getter.
export const observeNativePromise = (value: unknown): boolean => {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  try {
    return Boolean(
      Promise.prototype.then.call(
        value,
        () => undefined,
        () => undefined,
      ),
    );
  } catch {
    return false;
  }
};

export type MethodResult = { readonly value: unknown };

// Keep synchronous objects boxed across async boundaries to prevent thenable assimilation.
export const resolveInvocation = async (
  invocation: Invocation,
  result: MethodResult,
): Promise<MethodResult> => {
  if (invocation.resultMode === 'sync') return result;
  if (invocation.resultMode === 'async' || observeNativePromise(result.value))
    return { value: await result.value };
  return result;
};
