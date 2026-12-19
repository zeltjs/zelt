import type { GraphQLOutputType } from 'graphql';
import { getNullableType, isListType, isScalarType, isSpecifiedScalarType } from 'graphql';
import { createReferenceResolver } from '../../authoring/model-ref/main';
import type { EnumMembership } from '../enum/main';
import { mapItemOrReject } from '../execution.errors';
import type { ValidatedModelGraph } from '../model-contract/main';
import { isModelType } from '../references/main';
import type { GraphqlOutputValue } from '../value/main';
import { matchesValue } from '../value/main';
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

export type OutputProjector = (
  type: GraphQLOutputType,
  declared?: GraphqlOutputValue,
  field?: string,
) => Project | undefined;

const checked = (
  declared: GraphqlOutputValue | undefined,
  field: string | undefined,
  isEnumMember: EnumMembership,
  project: Project | undefined,
): Project | undefined => {
  if (!declared) return project;
  /** @throws {Error} */
  return (value) => {
    if (!validOutput(value, declared, isEnumMember))
      throw new Error(`GraphQL provider returned invalid ${field}`);
    return project ? project(value) : value;
  };
};

// Lists validate each element at its output path. Reference resolution itself validates the ID.
const validOutput = (
  value: unknown,
  declared: GraphqlOutputValue,
  isEnumMember: EnumMembership,
): boolean => {
  if (value === null || value === undefined) return matchesValue(value, declared, isEnumMember);
  if (declared.type.kind === 'array') return Array.isArray(value);
  return declared.type.kind === 'modelRef' || matchesValue(value, declared, isEnumMember);
};

const listItem = (declared: GraphqlOutputValue | undefined) =>
  declared?.type.kind === 'array' ? declared.type.item : undefined;

export const createOutputProjector = (
  graph: ValidatedModelGraph,
  isEnumMember: EnumMembership,
): OutputProjector => {
  const resolve = createReferenceResolver();
  const projectReference: Project = (value) =>
    value === null || value === undefined ? value : resolve(value);
  const outputFor: OutputProjector = (type, declared, field) => {
    const output = getNullableType(type);
    let project: Project | undefined;
    if (isListType(output)) {
      const item = outputFor(output.ofType, listItem(declared), field);
      project = item && projectList(item);
    } else if (isModelType(graph.models, output)) project = projectReference;
    else if (isScalarType(output) && !isSpecifiedScalarType(output)) project = protectScalarInput;
    return checked(declared, field, isEnumMember, project);
  };
  return outputFor;
};
