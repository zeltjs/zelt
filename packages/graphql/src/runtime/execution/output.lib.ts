import type { GraphQLOutputType } from 'graphql';
import {
  getNullableType,
  isCompositeType,
  isListType,
  isScalarType,
  isSpecifiedScalarType,
} from 'graphql';
import type { createReferenceResolver } from '../../authoring/model-ref/main';
import { completeListItem } from '../execution.errors';
import { observeNativePromise } from '../invocation/main';
import type { ValidatedModelGraph } from '../model-contract/main';
import { isModelType } from '../references/main';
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
  (value) => {
    if (!Array.isArray(value)) return value;
    // Read the element inside the failure boundary so throwing accessors keep their index.
    return Array.from({ length: value.length }, (_, index) =>
      completeListItem(() => item(value[index])),
    );
  };

type Projection = {
  readonly read: 'property' | 'default';
  readonly project: Project;
};

export type OutputProjector = (type: GraphQLOutputType) => Projection;
export const createOutputProjector = (
  graph: ValidatedModelGraph,
  resolve: ReturnType<typeof createReferenceResolver>,
): OutputProjector => {
  const reference: Projection = {
    read: 'property',
    project: (value) => (value === null || value === undefined ? value : resolve(value)),
  };
  const object: Projection = { read: 'default', project: protectObject };
  const scalar: Projection = { read: 'property', project: protectData };
  const direct: Projection = { read: 'default', project: (value) => value };
  const outputFor: OutputProjector = (type) => {
    const output = getNullableType(type);
    if (isListType(output)) {
      const item = outputFor(output.ofType);
      return { read: item.read, project: projectList(item.project) };
    }
    if (isModelType(graph.models, output)) return reference;
    if (isCompositeType(output)) return object;
    if (isScalarType(output) && !isSpecifiedScalarType(output)) return scalar;
    return direct;
  };
  return outputFor;
};
