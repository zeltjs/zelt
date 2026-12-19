import type { GraphQLOutputType } from 'graphql';
import { getNullableType, isListType, isScalarType, isSpecifiedScalarType } from 'graphql';
import { mapItemOrReject } from '../execution.errors';
import type { ValidatedModelGraph } from '../model-contract/main';
import { isModelType } from '../references/main';
import { modelHandle } from './model.lib';
import { protectScalarInput } from './scalar.lib';

type Project = (value: unknown) => unknown;

// Isolate failures at the list position where they occurred.
const projectList =
  (item: Project): Project =>
  (value) => {
    if (!Array.isArray(value)) return value;
    return Array.from(value, (element: unknown, index) =>
      mapItemOrReject(element, (entry) => {
        if (Object.getOwnPropertyDescriptor(value, index) === undefined)
          throw new Error('Missing GraphQL list item');
        return item(entry);
      }),
    );
  };

const projectOutput = (
  type: GraphQLOutputType,
  graph: ValidatedModelGraph,
): Project | undefined => {
  const output = getNullableType(type);
  if (isListType(output)) {
    const item = projectOutput(output.ofType, graph);
    return item && projectList(item);
  }
  if (isModelType(graph.models, output))
    return (value) => (value === null || value === undefined ? value : modelHandle(value));
  if (isScalarType(output) && !isSpecifiedScalarType(output)) return protectScalarInput;
  return undefined;
};

export type OutputProjector = (type: GraphQLOutputType) => Project | undefined;

export const createOutputProjector =
  (graph: ValidatedModelGraph): OutputProjector =>
  (type) =>
    projectOutput(type, graph);
