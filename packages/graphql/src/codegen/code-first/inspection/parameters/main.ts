type Method = import('typescript').MethodDeclaration;

/** The executor supplies no positional input to roots and only the parent to model methods. */
export const hasOnlyOptionalParameters = (method: Method, from: number): boolean =>
  method.parameters
    .slice(from)
    .every((parameter) => parameter.initializer !== undefined || parameter.questionToken);
