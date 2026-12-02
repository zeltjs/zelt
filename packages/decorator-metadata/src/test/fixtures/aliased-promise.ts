import { createClassDecorator, createMethodDecorator } from '../../index';

type Loaded<T> = { loaded: true; readonly value: T };
type Pending<T> = Promise<Loaded<T>>;

@createClassDecorator({ basePath: '/aliased' })
export class AliasedPromiseController {
  @createMethodDecorator({ method: 'GET', path: '/' })
  load(): Pending<string> {
    return Promise.resolve({ loaded: true, value: 'ok' });
  }

  @createMethodDecorator({ method: 'GET', path: '/nested' })
  nested(): { readonly inner: Pending<number> } {
    return { inner: Promise.resolve({ loaded: true, value: 1 }) };
  }
}
