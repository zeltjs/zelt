import { match } from 'ts-pattern';
export type GraphqlModelScalar = 'ID' | 'string' | 'number' | 'boolean';

export type GraphqlModelBinding = {
  readonly resolver: string;
  readonly method: string;
};

export type GraphqlModelValue =
  | { kind: 'customScalar'; readonly name: string }
  | { kind: 'scalar'; readonly name: GraphqlModelScalar }
  | { kind: 'array'; readonly item: GraphqlModelValue }
  | { kind: 'nullable'; readonly inner: GraphqlModelValue }
  | { kind: 'optional'; readonly inner: GraphqlModelValue }
  | { kind: 'opaque' };

export type GraphqlModelProperty = {
  readonly name: string;
  readonly optional: boolean;
  readonly value: GraphqlModelValue;
};

export type GraphqlProvider = {
  readonly provider: GraphqlModelBinding;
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
    }
  | {
      kind: 'provided';
      readonly provider: GraphqlModelBinding;
      readonly mode: 'single' | 'batch';
      readonly properties: readonly GraphqlModelProperty[];
    };

export type GraphqlModelResultShape =
  | { kind: 'one'; readonly nullable: boolean }
  | { kind: 'many'; readonly nullable: boolean; readonly itemNullable: boolean };

export type GraphqlModelField =
  | {
      kind: 'query';
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
    }
  | {
      kind: 'relation';
      readonly target: string;
      readonly shape: GraphqlModelResultShape;
      readonly dependencies: readonly string[];
      readonly mode: 'single' | 'batch';
    }
  | {
      kind: 'computed';
      readonly dependencies: readonly string[];
      readonly mode: 'single' | 'batch';
      readonly value: GraphqlModelValue;
    };

export type GraphqlModels = Readonly<Record<string, GraphqlModelDefinition>>;
export type GraphqlModelFields = Readonly<
  Record<string, Readonly<Record<string, GraphqlModelField>>>
>;

const nullableType = (type: string, nullable: boolean): string =>
  nullable ? type.replace(/!$/, '') : type;

/**
 * @throws {Error} from model.types.ts:anonymous_L20
 */
export const renderGraphqlModelValue = (value: GraphqlModelValue): string =>
  match(value)
    .with(
      { kind: 'scalar' },
      ({ name }) => `${{ ID: 'ID', string: 'String', number: 'Float', boolean: 'Boolean' }[name]}!`,
    )
    .with({ kind: 'customScalar' }, ({ name }) => `${name}!`)
    .with({ kind: 'array' }, ({ item }) => `[${renderGraphqlModelValue(item)}]!`)
    .with({ kind: 'nullable' }, ({ inner }) => nullableType(renderGraphqlModelValue(inner), true))
    .with({ kind: 'optional' }, ({ inner }) => nullableType(renderGraphqlModelValue(inner), true))
    .with({ kind: 'opaque' }, () => {
      throw new Error('Opaque model data cannot be exposed in GraphQL');
    })
    .exhaustive();

/**
 * @throws {Error} from model.types.ts:anonymous_L20
 */
export const renderGraphqlModelProperty = (property: GraphqlModelProperty): string =>
  nullableType(renderGraphqlModelValue(property.value), property.optional);

export const renderGraphqlModelResult = (
  target: string,
  shape: GraphqlModelResultShape,
): string => {
  const inner =
    shape.kind === 'one' ? `${target}!` : `[${nullableType(`${target}!`, shape.itemNullable)}]!`;
  return nullableType(inner, shape.nullable);
};

export const customScalarName = (value: GraphqlModelValue): string | undefined => {
  if (value.kind === 'customScalar') return value.name;
  if (value.kind === 'nullable' || value.kind === 'optional') return customScalarName(value.inner);
  if (value.kind === 'array') return customScalarName(value.item);
  return undefined;
};
