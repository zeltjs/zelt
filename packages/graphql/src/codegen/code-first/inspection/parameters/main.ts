import type { ModelMethod, RootMethod } from '../../resolver.types';

export const positionalParameters = (method: RootMethod | ModelMethod) =>
  method.declaration.parameters.slice(method.signature.thisParameter ? 1 : 0);

export const hasOnlyOptionalParameters = (
  method: RootMethod | ModelMethod,
  from: number,
): boolean =>
  positionalParameters(method)
    .slice(from)
    .every((parameter) => parameter.initializer !== undefined || parameter.questionToken);
