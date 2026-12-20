import type { GraphQLOutputType } from 'graphql';
import {
  getNullableType,
  isCompositeType,
  isListType,
  isScalarType,
  isSpecifiedScalarType,
} from 'graphql';
import { observeNativePromise } from '../invocation/main';
import { hasDataProperty } from './record.lib';

// Both async functions and graphql-js probe then on their result. Keep data
// boxed until its consumer (a codec, union discriminator or field) reads it.
class OutputData {
  constructor(readonly value: object) {}
}

export const outputData = (input: unknown): unknown =>
  input instanceof OutputData ? input.value : input;

const isObjectSource = (value: unknown) =>
  (value !== null && typeof value === 'object') || typeof value === 'function';

export const readOutputProperty = (source: unknown, key: string): unknown =>
  isObjectSource(source) && hasDataProperty(source, key) ? Reflect.get(source, key) : undefined;

const protectData = (value: unknown): unknown =>
  isObjectSource(value) && !observeNativePromise(value) ? new OutputData(value) : value;

const protectObject = (value: unknown): unknown =>
  value instanceof Error ? value : protectData(value);

type Project = (value: unknown) => unknown;

const projectList =
  (item: Project): Project =>
  (value) =>
    Array.isArray(value) ? Array.from(value, (entry: unknown) => item(entry)) : value;

type Projection = {
  readonly read: 'property' | 'default';
  readonly project: Project;
};

export type OutputProjector = (type: GraphQLOutputType) => Projection;

export const createOutputProjector = (): OutputProjector => {
  const object: Projection = { read: 'default', project: protectObject };
  const scalar: Projection = { read: 'property', project: protectData };
  const direct: Projection = { read: 'default', project: (value) => value };
  const outputFor: OutputProjector = (type) => {
    const output = getNullableType(type);
    if (isListType(output)) {
      const item = outputFor(output.ofType);
      return { read: item.read, project: projectList(item.project) };
    }
    if (isCompositeType(output)) return object;
    if (isScalarType(output) && !isSpecifiedScalarType(output)) return scalar;
    return direct;
  };
  return outputFor;
};
