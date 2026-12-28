import type { Hono } from 'hono';
import { matchedRoutes } from 'hono/route';
import type { RouterRoute } from 'hono/types';
import type { HttpMountableRouter } from './http.types';
import type { SkippedMiddlewareSets } from './middleware';
import type { HonoMiddleware } from './middleware/middleware.types';

// Positions distinguish separate mounts even when a raw router reuses one handler.
const entries = Symbol('http-route-entries');
type EntryMap = Map<number, SkippedMiddlewareSets | undefined>;
type Mount = HttpMountableRouter & { readonly [entries]?: EntryMap };
type Scope = (skipped: SkippedMiddlewareSets | undefined) => readonly HonoMiddleware[];

export const createMount = (router: Hono) =>
  Object.assign(router, { [entries]: new Map<number, SkippedMiddlewareSets | undefined>() });
export type HttpRouter = ReturnType<typeof createMount>;

export const registerEntry = (router: HttpRouter, skipped: SkippedMiddlewareSets): void => {
  router[entries].set(router.routes.length, skipped);
};

// Hono.route wraps child handlers with the child's error handler. Replay those
// registrations so the parent's middleware stays outside that error boundary.
export const mountChild = (
  parent: HttpRouter,
  child: Mount,
  path: string,
  staging: Hono,
  scope: Scope,
): void => {
  Reflect.apply(staging.route, staging, [path, child]);
  const declared = child[entries];
  const routes: RouterRoute[] = [];
  for (const [index, route] of staging.routes.entries()) {
    if (!declared || declared.has(index)) {
      const skipped = declared?.get(index);
      parent[entries].set(parent.routes.length + routes.length, skipped);
      for (const handler of scope(skipped)) routes.push({ ...route, handler });
    }
    routes.push(route);
  }
  // Only the temporary mount table is expanded. Hono retains the original
  // base path and child error wrappers when copying it to the parent.
  staging.routes = routes;
  parent.route('/', staging);
};

// Keep path-level middleware for unmatched requests, including CORS preflight.
// Hono represents both use() and all() as ALL, even for terminating handlers.
export const fallbackOnly =
  (middleware: HonoMiddleware): HonoMiddleware =>
  (c, next) => {
    if (matchedRoutes(c).some((route) => route.method !== 'ALL')) return next();
    return middleware(c, next);
  };
