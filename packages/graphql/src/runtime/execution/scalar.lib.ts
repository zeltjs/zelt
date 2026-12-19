// Async resolvers and graphql-js inspect `then` on objects. Only the codec knows the
// meaning of properties of a custom scalar, including a property named `then`.
class ScalarInput {
  constructor(readonly value: object) {}
}

export const scalarInput = (input: unknown): unknown =>
  input instanceof ScalarInput ? input.value : input;

export const protectScalarInput = (value: unknown): unknown => {
  if (
    (typeof value !== 'object' && typeof value !== 'function') ||
    value === null ||
    value instanceof Promise
  )
    return value;
  return new ScalarInput(value);
};
