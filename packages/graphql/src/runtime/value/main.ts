const scalarNames = {
  ID: 'ID',
  string: 'String',
  number: 'Float',
  boolean: 'Boolean',
} as const;

export type GraphqlModelScalar = keyof typeof scalarNames;

export type GraphqlOutputBase =
  | { kind: 'enum' | 'object'; readonly name: string }
  | { kind: 'customScalar'; readonly name: string }
  | { kind: 'scalar'; readonly name: GraphqlModelScalar };

export type GraphqlPrivateBase =
  | { kind: 'primitive'; readonly name: 'string' | 'number' | 'boolean' }
  | { kind: 'opaque' };

export type Value<T> = {
  readonly nullable: boolean;
  readonly undefinable: boolean;
  readonly type: T | { kind: 'array'; readonly item: Value<T> };
};

export type GraphqlOutputValue = Value<GraphqlOutputBase>;
export type GraphqlPrivateValue = Value<GraphqlPrivateBase>;
export type GraphqlModelValue = GraphqlOutputValue | GraphqlPrivateValue;

// Recursive generics can instantiate a new type at each level, escaping cycle detection.
export const MAX_LIST_DEPTH = 256;
export const descendList = (depth: number): number | undefined =>
  depth < MAX_LIST_DEPTH ? depth + 1 : undefined;

const renderType = (type: GraphqlOutputValue['type']): string => {
  if (type.kind === 'array') return `[${renderOutputValue(type.item)}]`;
  if (type.kind === 'scalar') return scalarNames[type.name];
  return type.name;
};

export const renderOutputValue = ({ type, nullable, undefinable }: GraphqlOutputValue): string =>
  renderType(type) + (nullable || undefinable ? '' : '!');

export const withinListDepth = (value: GraphqlModelValue): boolean => {
  let depth = 0;
  let current = value;
  while (current.type.kind === 'array') {
    const next = descendList(depth);
    if (next === undefined) return false;
    depth = next;
    current = current.type.item;
  }
  return true;
};
