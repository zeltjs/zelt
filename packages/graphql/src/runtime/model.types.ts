import { match } from 'ts-pattern';

const scalarNames = {
  ID: 'ID',
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
} as const;
export type GraphqlModelScalar = keyof typeof scalarNames;

export type GraphqlModelBinding = {
  readonly resolver: string;
  readonly method: string;
};

export type GraphqlModelValue =
  | { kind: 'primitive'; readonly name: 'string' | 'number' | 'boolean' }
  | { kind: 'enum' | 'object'; readonly name: string }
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
export const renderOutputValue = (value: GraphqlModelValue): string =>
  match(value)
    .with({ kind: 'scalar' }, ({ name }) => `${scalarNames[name]}!`)
    .with({ kind: 'enum' }, { kind: 'object' }, { kind: 'customScalar' }, ({ name }) => `${name}!`)
    .with({ kind: 'array' }, ({ item }) => `[${renderOutputValue(item)}]!`)
    .with({ kind: 'nullable' }, ({ inner }) => nullableType(renderOutputValue(inner), true))
    .with({ kind: 'optional' }, ({ inner }) => nullableType(renderOutputValue(inner), true))
    .with({ kind: 'primitive' }, { kind: 'opaque' }, () => {
      throw new Error('Opaque model data cannot be exposed in GraphQL');
    })
    .exhaustive();

/**
 * @throws {Error} from model.types.ts:anonymous_L20
 */
export const renderGraphqlModelProperty = (property: GraphqlModelProperty): string =>
  nullableType(renderOutputValue(property.value), property.optional);

export const renderGraphqlModelResult = (
  target: string,
  shape: GraphqlModelResultShape,
): string => {
  const inner =
    shape.kind === 'one' ? `${target}!` : `[${nullableType(`${target}!`, shape.itemNullable)}]!`;
  return nullableType(inner, shape.nullable);
};
