import { match, P } from 'ts-pattern';
import { parseInvocation } from '../invocation/main';
import type {
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelProperty,
  GraphqlModelResultShape,
  GraphqlProvider,
} from '../model.types';
import type { ValidatedModelGraph } from '../model-contract/main';
import { validateModelGraph } from '../model-contract/main';
import type { GraphqlOutputBase, GraphqlPrivateBase, Value } from '../value/main';
import { descendList } from '../value/main';

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

const parseOutput = (value: unknown) =>
  match(value)
    .returnType<GraphqlOutputBase | undefined>()
    .with({ kind: 'customScalar', name: P.string }, ({ name }) => ({ kind: 'customScalar', name }))
    .with({ kind: P.union('enum', 'object'), name: P.string }, ({ kind, name }) => ({ kind, name }))
    .with({ kind: 'scalar', name: P.union('ID', 'string', 'number', 'boolean') }, ({ name }) => ({
      kind: 'scalar',
      name,
    }))
    .otherwise(() => undefined);

const parsePrivate = (value: unknown) =>
  match(value)
    .returnType<GraphqlPrivateBase | undefined>()
    .with({ kind: 'primitive', name: P.union('string', 'number', 'boolean') }, ({ name }) => ({
      kind: 'primitive',
      name,
    }))
    .with({ kind: 'opaque' }, () => ({ kind: 'opaque' }))
    .otherwise(() => undefined);

const parseValue = <T extends GraphqlOutputBase | GraphqlPrivateBase>(
  value: unknown,
  leaf: (entry: unknown) => T | undefined,
  depth = 0,
): Value<T> | undefined => {
  const entry = record(value);
  if (!entry) return undefined;
  const nullable = entry['nullable'];
  const undefinable = entry['undefinable'];
  if (typeof nullable !== 'boolean' || typeof undefinable !== 'boolean') return undefined;
  const type = parseType(entry['type'], leaf, depth);
  return type && { nullable, undefinable, type };
};

const parseType = <T extends GraphqlOutputBase | GraphqlPrivateBase>(
  raw: unknown,
  leaf: (entry: unknown) => T | undefined,
  depth: number,
): Value<T>['type'] | undefined => {
  const entry = record(raw);
  if (!entry) return undefined;
  if (entry['kind'] !== 'array') return leaf(entry);
  const next = descendList(depth);
  if (next === undefined) return undefined;
  const item = parseValue(entry['item'], leaf, next);
  return item && { kind: 'array', item };
};

const parseProperty = (value: unknown): GraphqlModelProperty | undefined => {
  const entry = record(value);
  if (!entry) return undefined;
  const name = entry['name'];
  const optional = entry['optional'];
  if (typeof name !== 'string' || typeof optional !== 'boolean') return undefined;
  return match(entry['visibility'])
    .returnType<GraphqlModelProperty | undefined>()
    .with('private', (visibility) => {
      const typed = parseValue(entry['value'], parsePrivate);
      return typed && { name, optional, visibility, value: typed };
    })
    .with('public', (visibility) => {
      const typed = parseValue(entry['value'], parseOutput);
      return typed && { name, optional, visibility, value: typed };
    })
    .otherwise(() => undefined);
};

const parseArray = <T>(
  value: unknown,
  parse: (item: unknown) => T | undefined,
): readonly T[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const parsed: T[] = [];
  for (const raw of value) {
    const item = parse(raw);
    if (item === undefined) return undefined;
    parsed.push(item);
  }
  return parsed;
};

const parseNames = (raw: unknown) =>
  parseArray(raw, (name) => (typeof name === 'string' ? name : undefined));

const parseGroup = (item: unknown): GraphqlProvider | undefined => {
  const group = record(item);
  if (!group) return undefined;
  const mode = group['mode'];
  if (mode !== 'single' && mode !== 'batch') return undefined;
  const invocation = parseInvocation(group['invocation']);
  const dependencies = parseNames(group['dependencies']);
  const outputs = parseNames(group['outputs']);
  if (!invocation || !dependencies || !outputs) return undefined;
  return { invocation, mode, dependencies, outputs };
};

const parseModel = (raw: unknown): GraphqlModelDefinition | undefined => {
  const entry = record(raw);
  if (!entry) return undefined;
  const properties = parseArray(entry['properties'], parseProperty);
  if (!properties) return undefined;
  const kind = entry['kind'];
  if (kind === 'identity') return { kind, properties };
  if (kind !== 'grouped') return undefined;
  const providers = parseArray(entry['providers'], parseGroup);
  return providers && { kind, properties, providers };
};

const parseShape = (value: unknown): GraphqlModelResultShape | undefined => {
  const entry = record(value);
  if (!entry || typeof entry['nullable'] !== 'boolean') return undefined;
  if (entry['kind'] === 'one') return { kind: 'one', nullable: entry['nullable'] };
  if (entry['kind'] === 'many' && typeof entry['itemNullable'] === 'boolean') {
    return { kind: 'many', nullable: entry['nullable'], itemNullable: entry['itemNullable'] };
  }
  return undefined;
};

const parseField = (value: unknown): GraphqlModelField | undefined => {
  const entry = record(value);
  if (!entry) return undefined;
  return match(entry)
    .returnType<GraphqlModelField | undefined>()
    .with({ kind: 'query', target: P.string }, ({ target }) => {
      const shape = parseShape(entry['shape']);
      return shape ? { kind: 'query', target, shape } : undefined;
    })
    .with(
      { kind: 'relation', target: P.string, mode: P.union('single', 'batch') },
      ({ target, mode }) => parseRelation(entry, target, mode),
    )
    .otherwise(() => undefined);
};

const parseRelation = (
  entry: Record<string, unknown>,
  target: string,
  mode: 'single' | 'batch',
): GraphqlModelField | undefined => {
  const shape = parseShape(entry['shape']);
  if (!shape) return undefined;
  const dependencies = parseNames(entry['dependencies']);
  return dependencies ? { kind: 'relation', target, shape, dependencies, mode } : undefined;
};

const parseRecord = <T>(
  value: unknown,
  parse: (entry: unknown) => T | undefined,
): Record<string, T> | undefined => {
  const entries = record(value);
  if (!entries) return undefined;
  const output: [string, T][] = [];
  for (const [key, raw] of Object.entries(entries)) {
    const parsed = parse(raw);
    if (parsed === undefined) return undefined;
    output.push([key, parsed]);
  }
  return Object.fromEntries(output);
};

export const parseGraphqlModelManifest = (
  modelsValue: unknown,
  fieldsValue: unknown,
): ValidatedModelGraph | undefined => {
  const models = parseRecord(modelsValue, parseModel);
  const modelFields = parseRecord(fieldsValue, (value) => parseRecord(value, parseField));
  if (!models || !modelFields) return undefined;
  const checked = validateModelGraph(models, modelFields);
  return checked.kind === 'ok' ? checked.value : undefined;
};
