import type { Env, Input } from 'hono';
import { Context } from 'hono';
import { getPathNoStrict } from 'hono/utils/url';
import type { Next } from './middleware/middleware.types';
import { withResponseHeaders } from './response';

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
// Hono's res setter merges previous headers, and its reply helpers read the same
// internal response. Keep only this middleware's own headers in that response.
const exposeDownstream = (local: ReturnType<typeof createHonoContext>, downstream: Response) => {
  const response = withResponseHeaders(downstream, (headers) => {
    local.res.headers.forEach((value, name) => {
      if (name === 'set-cookie') headers.append(name, value);
      else headers.set(name, value);
    });
  });
  Object.defineProperty(local, 'res', { value: response, writable: true });
  local.finalized = true;
  const header = local.header;
  local.header = (name: string, value?: string, options?: { append?: boolean }) => {
    header(name, value, options);
    const target = local.res.headers;
    if (value === undefined) target.delete(name);
    else if (options?.append) target.append(name, value);
    else target.set(name, value);
  };
};

/** @throws {TypeError} */
export const runHonoMiddleware = async (
  middleware: import('hono').MiddlewareHandler,
  request: Request,
  next: Next,
): Promise<Response> => {
  const local = createHonoContext(request);
  const result = await middleware(local, async () => {
    exposeDownstream(local, await next());
  });
  if (result instanceof Response) return result;
  if (!local.finalized) throw new TypeError('Hono middleware did not produce a response');
  return local.res;
};
