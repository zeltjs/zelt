import { DefaultErrorHandler } from './error/default.error-handler';
import type { ResolvedRoute } from './routing';
import { routeExecution } from './routing';

export const fallbackErrorHandlers = [DefaultErrorHandler] as const;

export const routeResponseSources = (route: ResolvedRoute) => {
  const { middlewares, errorHandlers } = routeExecution(route);
  return {
    middlewares: middlewares.map(({ input, errorHandlers }) => ({
      middleware: typeof input === 'function' ? input : input.middleware,
      errorHandlers,
    })),
    errorHandlers,
    fallback: fallbackErrorHandlers[0],
  };
};
