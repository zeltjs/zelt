import type { MiddlewareIdentifier, MiddlewareInput } from './middleware.types';
export type SkippedMiddlewareSets = {
  readonly classLevel: ReadonlySet<MiddlewareIdentifier>;
  readonly methodLevel: ReadonlySet<MiddlewareIdentifier>;
};

export type MiddlewareSkipScope = 'default' | 'method';

export const middlewareIdentity = (input: MiddlewareInput): MiddlewareIdentifier => {
  if (typeof input === 'function') return input;
  return input.middleware;
};

export const shouldSkipMiddleware = (
  skipped: SkippedMiddlewareSets | undefined,
  identifier: MiddlewareIdentifier,
  scope: MiddlewareSkipScope,
): boolean => {
  if (!skipped) return false;
  if (scope === 'method') return skipped.methodLevel.has(identifier);
  return skipped.classLevel.has(identifier) || skipped.methodLevel.has(identifier);
};
