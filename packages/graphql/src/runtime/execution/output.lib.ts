import type { GraphQLOutputType } from 'graphql';
import { getNullableType, isListType, isScalarType, isSpecifiedScalarType } from 'graphql';
import { createReferenceResolver } from '../../authoring/model-ref/main';
import { mapItemOrReject } from '../execution.errors';
import type { ValidatedModelGraph } from '../model-contract/main';
import { isModelType } from '../references/main';
import { protectScalarInput } from './scalar.lib';

type Project = (value: unknown) => unknown;

const projectList =
  (item: Project): Project =>
  (value) => {
    if (!Array.isArray(value)) return value;
    // Read the element inside the failure boundary so throwing accessors keep their index.
    return Array.from({ length: value.length }, (_, index) =>
      mapItemOrReject(value, () => {
        if (Object.getOwnPropertyDescriptor(value, index) === undefined)
          throw new Error('Missing GraphQL list item');
        return item(value[index]);
      }),
    );
  };

export type OutputProjector = (type: GraphQLOutputType) => Project | undefined;
export const createOutputProjector = (graph: ValidatedModelGraph): OutputProjector => {
  const resolve = createReferenceResolver();
  const projectReference: Project = (value) =>
    value === null || value === undefined ? value : resolve(value);
  const outputFor: OutputProjector = (type) => {
    const output = getNullableType(type);
    let project: Project | undefined;
    if (isListType(output)) {
      const item = outputFor(output.ofType);
      project = item && projectList(item);
    } else if (isModelType(graph.models, output)) project = projectReference;
    else if (isScalarType(output) && !isSpecifiedScalarType(output)) project = protectScalarInput;
    return project;
  };
  return outputFor;
};
