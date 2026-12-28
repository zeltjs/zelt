import type { Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import { findTargetHandler } from 'hono/utils/handler';

import type { HonoMiddleware, MiddlewareIdentifier } from './middleware.types';

export type SkippedMiddlewareSets = {
  readonly classLevel: ReadonlySet<MiddlewareIdentifier>;
  readonly methodLevel: ReadonlySet<MiddlewareIdentifier>;
};

type Registration =
  | { kind: 'end' }
  | { kind: 'middleware'; readonly end: HonoMiddleware | undefined }
  | { kind: 'controller'; readonly skipped: SkippedMiddlewareSets };
const registrations = new WeakMap<object, Registration>();

export const attachSkippedMiddlewares = (handler: object, skipped: SkippedMiddlewareSets): void => {
  registrations.set(handler, { kind: 'controller', skipped });
};

export const asMiddleware = (handler: HonoMiddleware, end?: HonoMiddleware): HonoMiddleware => {
  registrations.set(handler, { kind: 'middleware', end });
  return handler;
};

export const createModuleEnd = (): HonoMiddleware => {
  const end: HonoMiddleware = (_c, next) => next();
  registrations.set(end, { kind: 'end' });
  return end;
};

type Match = {
  readonly outside: boolean;
  readonly skipped: SkippedMiddlewareSets | undefined;
  readonly controller: SkippedMiddlewareSets | undefined;
};

// route() flattens mounts, but preserves handler order. In reverse order an
// end between a middleware and its next possible responder excludes that
// responder. Clearing at each responder also separates repeated mounts.
const inspectMatches = (routes: ReturnType<typeof matchedRoutes>): readonly Match[] => {
  const ends = new Set<object | undefined>();
  const matches: Match[] = [];
  let controller: SkippedMiddlewareSets | undefined;
  let skipped: SkippedMiddlewareSets | undefined;
  for (let index = routes.length - 1; index >= 0; index--) {
    const route = routes[index];
    if (!route) continue;
    const handler = findTargetHandler(route.handler);
    const registration = registrations.get(handler) ?? { kind: 'foreign', skipped: undefined };
    if (registration.kind === 'end') {
      ends.add(handler);
      continue;
    }
    if (registration.kind === 'middleware') {
      matches[index] = {
        outside: ends.has(registration.end),
        skipped,
        controller,
      };
      continue;
    }
    // A foreign handler may answer or delegate, regardless of its arity.
    ends.clear();
    skipped = registration.skipped;
    if (skipped) controller = skipped;
    matches[index] = { outside: false, skipped, controller };
  }
  return matches;
};

const matchesByContext = new WeakMap<Context, readonly Match[]>();

export const getMiddlewareMatch = (c: Context): Match => {
  let matches = matchesByContext.get(c);
  if (!matches) {
    const routes = matchedRoutes(c);
    // Preflight and unmatched paths retain path-level middleware.
    matches = routes.every((route) => route.method === 'ALL') ? [] : inspectMatches(routes);
    matchesByContext.set(c, matches);
  }
  return matches[c.req.routeIndex] ?? { outside: false, skipped: undefined, controller: undefined };
};
