import { DefaultErrorHandler } from './error/default.error-handler';
import type { ResolvedRoute } from './routing';

export const fallbackErrorHandlers = [DefaultErrorHandler] as const;

export const routeResponseSources = (route: ResolvedRoute) => ({
  middlewares: [
    ...route.scopes.flatMap((scope) => scope.middlewares),
    ...route.controllerMiddlewares,
    ...route.methodMiddlewares,
  ].map((input) => (typeof input === 'function' ? input : input.middleware)),
  errorHandlers: route.scopes.toReversed().flatMap((scope) => scope.errorHandlers),
  fallback: fallbackErrorHandlers[0],
});
