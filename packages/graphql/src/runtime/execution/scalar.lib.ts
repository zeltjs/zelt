import type { GraphQLOutputType } from 'graphql';
import { getNullableType, isListType, isScalarType, isSpecifiedScalarType } from 'graphql';

// Async resolvers and graphql-js inspect `then` on objects. Only the codec knows the
// meaning of properties of a custom scalar, including a property named `then`.
class ScalarInput {
  constructor(readonly value: object) {}
}

export const scalarInput = (input: unknown): unknown =>
  input instanceof ScalarInput ? input.value : input;

type Protect = (value: unknown) => unknown;

const protect: Protect = (value) => {
  if (
    (typeof value !== 'object' && typeof value !== 'function') ||
    value === null ||
    value instanceof Error ||
    value instanceof Promise
  )
    return value;
  return new ScalarInput(value);
};

export const protectScalarInput = (type: GraphQLOutputType): Protect | undefined => {
  const output = getNullableType(type);
  if (isListType(output)) {
    const item = protectScalarInput(output.ofType);
    return item ? (value) => (Array.isArray(value) ? value.map(item) : value) : undefined;
  }
  return isScalarType(output) && !isSpecifiedScalarType(output) ? protect : undefined;
};
