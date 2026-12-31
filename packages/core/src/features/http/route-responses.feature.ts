import { DefaultErrorHandler } from './error/default.error-handler';
import type { ResolvedRoute } from './routing';

export const fallbackErrorHandlers = [DefaultErrorHandler] as const;

export const routeResponseSources = (route: ResolvedRoute) => {
  const handlersAt = (depth: number) =>
    route.scopes
      .slice(0, depth)
      .toReversed()
      .map((scope) => scope.errorHandlers)
      .filter((group) => group.length);
  const errorHandlers = handlersAt(route.scopes.length);
  const middlewares = route.scopes.flatMap((scope, index) => {
    const groups = handlersAt(index + 1);
    return scope.middlewares.map((input) => ({
      middleware: typeof input === 'function' ? input : input.middleware,
      errorHandlers: groups,
    }));
  });
  for (const input of [...route.controllerMiddlewares, ...route.methodMiddlewares]) {
    middlewares.push({
      middleware: typeof input === 'function' ? input : input.middleware,
      errorHandlers,
    });
  }
  return { middlewares, errorHandlers, fallback: fallbackErrorHandlers[0] };
};
