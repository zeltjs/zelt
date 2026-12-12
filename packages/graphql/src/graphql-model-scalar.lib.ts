import { match } from 'ts-pattern';
import type {
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelProperty,
  GraphqlModelValue,
} from './graphql-model.types';
import type { GraphqlScalarRef } from './type-to-graphql.lib';

type Analyzed = {
  readonly models: Readonly<Record<string, GraphqlModelDefinition<GraphqlScalarRef>>>;
  readonly fields: Readonly<
    Record<string, Readonly<Record<string, GraphqlModelField<GraphqlScalarRef>>>>
  >;
};

type Named = {
  readonly models: Record<string, GraphqlModelDefinition>;
  readonly fields: Record<string, Record<string, GraphqlModelField>>;
};

const valueRefs = (value: GraphqlModelValue<GraphqlScalarRef>): readonly GraphqlScalarRef[] =>
  match(value)
    .with({ kind: 'custom' }, ({ scalar }) => [scalar])
    .with({ kind: 'array' }, ({ item }) => valueRefs(item))
    .with({ kind: 'nullable' }, { kind: 'optional' }, ({ inner }) => valueRefs(inner))
    .with({ kind: 'scalar' }, { kind: 'opaque' }, () => [])
    .exhaustive();

/** Every custom scalar the models expose, in declaration order. */
export const modelScalarRefs = (analyzed: Analyzed): readonly GraphqlScalarRef[] => [
  ...Object.values(analyzed.models).flatMap((model) =>
    model.properties.flatMap((property) => valueRefs(property.value)),
  ),
  ...Object.values(analyzed.fields).flatMap((owned) =>
    Object.values(owned).flatMap((field) =>
      field.kind === 'computed' ? valueRefs(field.value) : [],
    ),
  ),
];

type ScalarName = (ref: GraphqlScalarRef) => string;

const nameValue = (
  value: GraphqlModelValue<GraphqlScalarRef>,
  name: ScalarName,
): GraphqlModelValue =>
  match(value)
    .returnType<GraphqlModelValue>()
    .with({ kind: 'custom' }, ({ scalar }) => ({ kind: 'custom', scalar: name(scalar) }))
    .with({ kind: 'array' }, ({ item }) => ({ kind: 'array', item: nameValue(item, name) }))
    .with({ kind: 'nullable' }, ({ inner }) => ({
      kind: 'nullable',
      inner: nameValue(inner, name),
    }))
    .with({ kind: 'optional' }, ({ inner }) => ({
      kind: 'optional',
      inner: nameValue(inner, name),
    }))
    .with({ kind: 'scalar' }, { kind: 'opaque' }, (plain) => plain)
    .exhaustive();

const nameProperty = (
  property: GraphqlModelProperty<GraphqlScalarRef>,
  name: ScalarName,
): GraphqlModelProperty => ({ ...property, value: nameValue(property.value, name) });

const nameModel = (
  model: GraphqlModelDefinition<GraphqlScalarRef>,
  name: ScalarName,
): GraphqlModelDefinition => ({
  ...model,
  properties: model.properties.map((property) => nameProperty(property, name)),
});

const nameField = (
  field: GraphqlModelField<GraphqlScalarRef>,
  name: ScalarName,
): GraphqlModelField =>
  field.kind === 'computed' ? { ...field, value: nameValue(field.value, name) } : field;

const mapRecord = <T, U>(
  entries: Readonly<Record<string, T>>,
  map: (value: T) => U,
): Record<string, U> =>
  Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, map(value)]));

/** Replaces each custom scalar's module reference with its GraphQL scalar name. */
export const nameModelScalars = (analyzed: Analyzed, name: ScalarName): Named => ({
  models: mapRecord(analyzed.models, (model) => nameModel(model, name)),
  fields: mapRecord(analyzed.fields, (owned) =>
    mapRecord(owned, (field) => nameField(field, name)),
  ),
});
