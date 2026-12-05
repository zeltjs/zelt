import type { GqlOutput } from '../../index';
import { Query, Resolver } from '../../index';
import type { CentsScalar } from './return-type-scalar';

// Declared here on purpose: the annotation below spells Promise, and the type is not one.
type Promise<T> = { readonly payload: T };

@Resolver()
export class DeclaredPromise {
  @Query()
  f(): Promise<GqlOutput<typeof CentsScalar>> {
    return { payload: { cents: 1299 } };
  }
}
