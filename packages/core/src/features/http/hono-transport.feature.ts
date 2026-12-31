import type { Env, Input } from 'hono';
import { Context } from 'hono';
import { getPathNoStrict } from 'hono/utils/url';
import type { Next } from './middleware/middleware.types';

export const createHonoContext = (request: Request): Context<Env, string, Input> =>
  new Context<Env, string, Input>(request, { env: {}, path: getPathNoStrict(request) });

export const createHonoRouter = async (routes: readonly { readonly fullPath: string }[]) => {
  const { Hono } = await import('hono');
  // RegExpRouter interprets literal @ and | in parameterized paths as pattern syntax.
  if (routes.some((route) => /[@|]/u.test(route.fullPath))) {
    const { TrieRouter } = await import('hono/router/trie-router');
    return new Hono({ strict: false, router: new TrieRouter() });
  }
  return new Hono({ strict: false });
};
/** @throws {TypeError} */
export const runHonoMiddleware = async (
  middleware: import('hono').MiddlewareHandler,
  request: Request,
  next: Next,
): Promise<Response> => {
  const local = createHonoContext(request);
  const result = await middleware(local, async () => {
    // Materialize prepared headers so Hono merges them into the downstream response.
    void local.res;
    local.res = await next();
  });
  if (result instanceof Response) return result;
  if (!local.finalized) throw new TypeError('Hono middleware did not produce a response');
  return local.res;
};
