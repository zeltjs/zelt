import type { Env, Input } from 'hono';
import { Context } from 'hono';
import { getPathNoStrict } from 'hono/utils/url';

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
