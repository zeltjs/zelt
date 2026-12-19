import { match, P } from 'ts-pattern';
import type {
  GraphqlModelDefinition,
  GraphqlModelField,
  GraphqlModelFields,
  GraphqlModelProperty,
  GraphqlModels,
  GraphqlProvider,
} from '../model.types';
import { MAX_LIST_DEPTH, withinListDepth } from '../value/main';

const modelProof = Symbol('validated model');
const graphProof = Symbol('validated model graph');

export type ValidatedModel = GraphqlModelDefinition & { [modelProof]: true };
export type ValidatedModelGraph = {
  readonly models: Readonly<Record<string, ValidatedModel>>;
  readonly modelFields: GraphqlModelFields;
  [graphProof]: true;
};

type Result<T> = { kind: 'ok'; readonly value: T } | { kind: 'rejected'; readonly reason: string };
type Fields = ReadonlyMap<string, GraphqlModelField>;
type Sources = ReadonlyMap<string, GraphqlProvider>;
const rejected = (reason: string): Result<never> => ({ kind: 'rejected', reason });

const validId = (property: GraphqlModelProperty): boolean =>
  match(property)
    .with(
      {
        name: 'id',
        visibility: 'public',
        optional: false,
        value: {
          nullable: false,
          undefinable: false,
          type: { kind: 'scalar', name: P.union('string', 'ID') },
        },
      },
      () => true,
    )
    .otherwise(() => false);

const propertyNames = (
  name: string,
  model: GraphqlModelDefinition,
  fields: Fields,
): Result<ReadonlySet<string>> => {
  const keys = new Set<string>();
  for (const p of model.properties) {
    if (keys.has(p.name) || fields.has(p.name))
      return rejected(`duplicate field ${name}.${p.name}`);
    if (p.name.startsWith('$') !== (p.visibility === 'private'))
      return rejected(`invalid visibility for ${name}.${p.name}`);
    if (!withinListDepth(p.value))
      return rejected(`${name}.${p.name} exceeds ${MAX_LIST_DEPTH} nested lists`);
    keys.add(p.name);
  }
  if (!model.properties.some(validId))
    return rejected(`model ${name} requires a non-null scalar id`);
  return { kind: 'ok', value: keys };
};

const supplyIssue = (owner: string, provider: GraphqlProvider) => {
  if (!provider.outputs.some((key) => key !== 'id'))
    return 'provider must supply at least one field other than id';
  if (new Set(provider.outputs).size !== provider.outputs.length)
    return `duplicate provider output on ${owner}`;
  return undefined;
};

const claimed = (key: string, sources: Sources, fields: Fields) =>
  sources.has(key) || fields.has(key);

const indexProviders = (
  owner: string,
  providers: readonly GraphqlProvider[],
  keys: ReadonlySet<string>,
  fields: Fields,
): Result<Sources> => {
  const sources = new Map<string, GraphqlProvider>();
  const invocations = providers.map(({ invocation }) =>
    JSON.stringify([invocation.resolver, invocation.method]),
  );
  if (new Set(invocations).size !== providers.length)
    return rejected(`duplicate provider invocation on ${owner}`);
  for (const provider of providers) {
    const issue = supplyIssue(owner, provider);
    if (issue) return rejected(issue);
    for (const key of provider.outputs.filter((name) => name !== 'id')) {
      if (claimed(key, sources, fields)) return rejected(`duplicate field ${owner}.${key}`);
      if (!keys.has(key)) return rejected(`${owner} has no property ${key}`);
      sources.set(key, provider);
    }
  }
  return { kind: 'ok', value: sources };
};

const isSource = (name: string, sources: Sources) => name === 'id' || sources.has(name);

type Dependent = Pick<GraphqlProvider, 'mode' | 'dependencies'>;

const dependencyIssue = (
  owner: string,
  method: Dependent,
  sources: Sources,
  fields: Fields,
): string | undefined => {
  const { mode, dependencies } = method;
  const batchRequiresId = mode === 'batch' && !dependencies.includes('id');
  if (batchRequiresId) return 'batch parent Pick requires id';
  if (new Set(dependencies).size !== dependencies.length) return 'duplicate dependency';
  for (const key of dependencies) {
    if (isSource(key, sources)) continue;
    if (fields.has(key))
      return `dependency ${key} is a relation; depend on the properties ${owner}.${key} is resolved from`;
    return `unknown source dependency ${key}: ${owner} does not supply or resolve it`;
  }
  return undefined;
};

// Relations can point back to their parent. Only provider dependencies must form a DAG.
const cycleIssue = (name: string, sources: Sources): string | undefined => {
  const done = new Set(['id']);
  const active = new Set<string>();
  const stack: string[] = [];
  for (const start of sources.keys()) {
    if (done.has(start)) continue;
    stack.push(start);
    for (let key = stack.at(-1); key !== undefined; key = stack.at(-1)) {
      active.add(key);
      const dependency = sources.get(key)?.dependencies.find((dep) => !done.has(dep));
      if (dependency === undefined) {
        done.add(key);
        active.delete(key);
        stack.pop();
      } else if (active.has(dependency)) {
        const cycle = [...stack.slice(stack.indexOf(dependency)), dependency];
        return `dependency cycle ${cycle.map((k) => `${name}.${k}`).join(' -> ')}`;
      } else stack.push(dependency);
    }
  }
  return undefined;
};

const modelIssue = (
  owner: string,
  providers: readonly GraphqlProvider[],
  fields: Fields,
  sources: Sources,
  keys: ReadonlySet<string>,
) => {
  for (const provider of providers) {
    const issue = dependencyIssue(owner, provider, sources, fields);
    if (issue) return `${provider.invocation.resolver}.${provider.invocation.method}: ${issue}`;
  }
  for (const [key, field] of fields) {
    if (field.kind !== 'relation') return `expected relation ${owner}.${key}`;
    const issue = dependencyIssue(owner, field, sources, fields);
    if (issue) return `${owner}.${key}: ${issue}`;
  }
  const missing = [...keys].find((key) => !isSource(key, sources));
  if (missing !== undefined)
    return `${owner}.${missing} has no resolver; supply it from @ResolveMultiField or @Relation`;
  return cycleIssue(owner, sources);
};

export const validateModel = (
  name: string,
  model: GraphqlModelDefinition,
  members: Readonly<Record<string, GraphqlModelField>>,
): Result<ValidatedModel> => {
  const fields = new Map(Object.entries(members));
  const names = propertyNames(name, model, fields);
  if (names.kind === 'rejected') return names;
  const providers = model.kind === 'grouped' ? model.providers : [];
  if (model.kind === 'grouped' && !providers.length)
    return rejected(`empty provider group for ${name}`);
  const sources = indexProviders(name, providers, names.value, fields);
  if (sources.kind === 'rejected') return sources;
  const issue = modelIssue(name, providers, fields, sources.value, names.value);
  if (issue) return rejected(issue);
  const value: ValidatedModel = { ...model, [modelProof]: true };
  Object.defineProperty(value, modelProof, { enumerable: false });
  return { kind: 'ok', value };
};

const referenceIssue = (names: ReadonlySet<string>, fields: GraphqlModelFields) => {
  for (const [owner, members] of Object.entries(fields)) {
    if (owner !== 'Query' && !names.has(owner)) return `unknown model ${owner}`;
    for (const [name, field] of Object.entries(members)) {
      if ((owner === 'Query') !== (field.kind === 'query'))
        return `invalid owner for ${owner}.${name}`;
      if (!names.has(field.target)) return `unknown target ${field.target} for ${owner}.${name}`;
    }
  }
  return undefined;
};

export const validateModelGraph = (
  models: GraphqlModels,
  modelFields: GraphqlModelFields,
): Result<ValidatedModelGraph> => {
  const names = new Set(Object.keys(models));
  if (names.has('Query')) return rejected('Query is reserved for root fields');
  const issue = referenceIssue(names, modelFields);
  if (issue) return rejected(issue);
  const entries: [string, ValidatedModel][] = [];
  const fields = new Map(Object.entries(modelFields));
  for (const [name, model] of Object.entries(models)) {
    const result = validateModel(name, model, fields.get(name) ?? {});
    if (result.kind === 'rejected') return result;
    entries.push([name, result.value]);
  }
  const value: ValidatedModelGraph = {
    models: Object.fromEntries(entries),
    modelFields,
    [graphProof]: true,
  };
  Object.defineProperty(value, graphProof, { enumerable: false });
  return { kind: 'ok', value };
};
