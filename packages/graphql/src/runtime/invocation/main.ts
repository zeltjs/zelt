import type { GraphQLOutputType } from 'graphql';
import { getNullableType, isObjectType } from 'graphql';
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
    if (!Reflect.has(value, 'then')) return false;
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
  // Even a stale synchronous binding must observe a native promise rejection.
  if (invocation.resultMode === 'async' || observeNativePromise(result.value))
    return { value: await result.value };
  return result;
};

// A method named then receives GraphQL arguments. Promise assimilation
// would call it with resolve and reject instead.
export const declaresThenField = (type: GraphQLOutputType): boolean => {
  const output = getNullableType(type);
  return isObjectType(output) && output.getFields()['then'] !== undefined;
};
