import type { Invocation } from './invocation/main';
import type { GraphqlOutputValue, GraphqlPrivateValue } from './value/main';
import { renderOutputValue } from './value/main';

export type {
  GraphqlModelScalar,
  GraphqlModelValue,
  GraphqlOutputValue,
  GraphqlPrivateValue,
} from './value/main';
export { MAX_LIST_DEPTH, renderOutputValue } from './value/main';
export type GraphqlModelBinding = Invocation;

export type GraphqlModelProperty = {
  readonly name: string;
  readonly optional: boolean;
} & (
  | { visibility: 'public'; readonly value: GraphqlOutputValue }
  | { visibility: 'private'; readonly value: GraphqlPrivateValue }
);

export type GraphqlProvider = {
  readonly invocation: Invocation;
  readonly dependencies: readonly string[];
  readonly outputs: readonly string[];
  readonly mode: 'single' | 'batch';
};
export type GraphqlModelDefinition =
  | {
      kind: 'grouped';
      readonly providers: readonly GraphqlProvider[];
      readonly properties: readonly GraphqlModelProperty[];
    }
  | {
      kind: 'identity';
      readonly properties: readonly GraphqlModelProperty[];
    };

export type GraphqlModelResultShape =
  | { kind: 'one'; readonly nullable: boolean }
  | { kind: 'many'; readonly nullable: boolean; readonly itemNullable: boolean };

export type GraphqlModelField =
  | {
      kind: 'query';
      readonly invocation: Invocation;
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
    }
  | {
      kind: 'relation';
      readonly invocation: Invocation;
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
      readonly dependencies: readonly string[];
      readonly mode: 'single' | 'batch';
    };

export type GraphqlModels = Readonly<Record<string, GraphqlModelDefinition>>;
export type GraphqlModelFields = Readonly<
  Record<string, Readonly<Record<string, GraphqlModelField>>>
>;

const nullableType = (type: string, nullable: boolean): string =>
  nullable ? type.replace(/!$/, '') : type;

export const renderGraphqlModelProperty = (
  property: Extract<GraphqlModelProperty, { visibility: 'public' }>,
): string => nullableType(renderOutputValue(property.value), property.optional);

export const renderGraphqlModelResult = (
  target: string,
  shape: GraphqlModelResultShape,
): string => {
  const inner =
    shape.kind === 'one' ? `${target}!` : `[${nullableType(`${target}!`, shape.itemNullable)}]!`;
  return nullableType(inner, shape.nullable);
};
