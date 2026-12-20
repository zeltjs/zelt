const scalarNames = {
  ID: 'ID',
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
} as const;

export type GraphqlModelScalar = keyof typeof scalarNames;

export type GraphqlOutputBase =
  | { kind: 'enum' | 'object' | 'modelRef'; readonly name: string }
  | { kind: 'customScalar'; readonly name: string }
  | { kind: 'scalar'; readonly name: GraphqlModelScalar };

export type Value<T> = {
  readonly nullable: boolean;
  readonly undefinable: boolean;
  readonly type: T | { kind: 'array'; readonly item: Value<T> };
};

export type GraphqlOutputValue = Value<GraphqlOutputBase>;

// Recursive generics can instantiate a new type at each level, escaping cycle detection.
export const MAX_LIST_DEPTH = 256;
export const descendList = (depth: number): number | undefined =>
  depth < MAX_LIST_DEPTH ? depth + 1 : undefined;

const renderType = (type: GraphqlOutputValue['type']): string => {
  if (type.kind === 'array') return `[${renderOutputValue(type.item)}]`;
  if (type.kind === 'scalar') return scalarNames[type.name];
  return type.name;
};

export const isNullableOutput = (
  value: Pick<Value<unknown>, 'nullable' | 'undefinable'>,
): boolean => value.nullable || value.undefinable;

export const renderOutputValue = (value: GraphqlOutputValue): string =>
  renderType(value.type) + (isNullableOutput(value) ? '' : '!');

export const outputBase = <T extends GraphqlOutputBase>(value: Value<T>): T => {
  let leaf = value.type;
  while (leaf.kind === 'array') leaf = leaf.item.type;
  return leaf;
};
