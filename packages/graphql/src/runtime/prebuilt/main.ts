import type { GraphQLSchema } from 'graphql';
import { buildSchema } from 'graphql';
import { parseGqlScalar } from '../../authoring/scalar/main';
import { parseInvocation } from '../invocation/main';
import type { ValidatedModelGraph } from '../model-contract/main';
import type {
  GeneratedGraphqlBinding,
  GeneratedGraphqlRuntime,
  GraphqlPrebuiltEntry,
} from './manifest.types';
import { parseGraphqlModelManifest } from './model-manifest.lib';
import { validateGraphqlModelSchema } from './model-schema.lib';

const toObject = (value: unknown): object | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value;
};

const readProperty = (value: object, key: string): unknown => Reflect.get(value, key);

const parseStringRecord = (value: unknown): Record<string, string> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== 'string') return undefined;
    output[key] = entry;
  }
  return output;
};

const parseGeneratedGraphqlBindings = (
  value: unknown,
): GeneratedGraphqlRuntime['bindings'] | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: GeneratedGraphqlRuntime['bindings'] = {};
  for (const [typeName, fieldsValue] of Object.entries(record)) {
    const fields = toObject(fieldsValue);
    if (!fields) return undefined;
    output[typeName] = {};
    for (const [fieldName, bindingValue] of Object.entries(fields)) {
      const binding = parseInvocation(bindingValue);
      if (!binding) return undefined;
      output[typeName][fieldName] = binding;
    }
  }
  return output;
};

const parseRuntimeEnumFields = (
  value: unknown,
): NonNullable<GeneratedGraphqlRuntime['enumFields']> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: NonNullable<GeneratedGraphqlRuntime['enumFields']> = {};
  for (const [typeName, fieldsValue] of Object.entries(record)) {
    const fields = toObject(fieldsValue);
    if (!fields) return undefined;
    output[typeName] = {};
    for (const [fieldName, mappingValue] of Object.entries(fields)) {
      const mapping = parseStringRecord(mappingValue);
      if (!mapping) return undefined;
      output[typeName][fieldName] = mapping;
    }
  }
  return output;
};

const parseRuntimeScalars = (
  value: unknown,
): NonNullable<GeneratedGraphqlRuntime['scalars']> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: NonNullable<GeneratedGraphqlRuntime['scalars']> = {};
  for (const [typeName, scalarValue] of Object.entries(record)) {
    const scalar = parseGqlScalar(scalarValue);
    if (!scalar) return undefined;
    output[typeName] = scalar;
  }
  return output;
};

const parseGeneratedGraphqlRuntimeBase = (
  record: object,
): Pick<GeneratedGraphqlRuntime, 'bindings' | 'schemaSdl'> | undefined => {
  const schemaSdl = readProperty(record, 'schemaSdl');
  if (typeof schemaSdl !== 'string') return undefined;
  const bindings = parseGeneratedGraphqlBindings(readProperty(record, 'bindings'));
  if (!bindings) return undefined;
  return { schemaSdl, bindings };
};

const addOptionalRuntimeEnumFields = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const enumFieldsValue = readProperty(record, 'enumFields');
  if (enumFieldsValue === undefined) return runtime;
  const enumFields = parseRuntimeEnumFields(enumFieldsValue);
  return enumFields ? { ...runtime, enumFields } : undefined;
};

const addOptionalRuntimeScalars = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const scalarsValue = readProperty(record, 'scalars');
  if (scalarsValue === undefined) return runtime;
  const scalars = parseRuntimeScalars(scalarsValue);
  return scalars ? { ...runtime, scalars } : undefined;
};

const addTypeChecks = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const raw = readProperty(record, 'typeChecks');
  if (raw === undefined) return runtime;
  const checks = toObject(raw);
  if (!checks) return undefined;
  const entries: [string, GeneratedGraphqlBinding][] = [];
  for (const [name, value] of Object.entries(checks)) {
    const binding = parseInvocation(value);
    if (!binding) return undefined;
    entries.push([name, binding]);
  }
  return { ...runtime, typeChecks: Object.fromEntries(entries) };
};

const addOptionalRuntimeModels = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const models = readProperty(record, 'models');
  const modelFields = readProperty(record, 'modelFields');
  if (models === undefined && modelFields === undefined) return runtime;
  const manifest = parseGraphqlModelManifest(models, modelFields);
  return manifest ? { ...runtime, ...manifest } : undefined;
};

const parseGeneratedGraphqlRuntime = (value: unknown): GeneratedGraphqlRuntime | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const base = parseGeneratedGraphqlRuntimeBase(record);
  if (!base) return undefined;
  const withEnumFields = addOptionalRuntimeEnumFields(base, record);
  if (!withEnumFields) return undefined;
  const withScalars = addOptionalRuntimeScalars(withEnumFields, record);
  if (!withScalars) return undefined;
  const withChecks = addTypeChecks(withScalars, record);
  if (!withChecks) return undefined;
  return addOptionalRuntimeModels(withChecks, record);
};

export const parseGraphqlPrebuiltEntry = (value: unknown): GraphqlPrebuiltEntry | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const runtime = parseGeneratedGraphqlRuntime(readProperty(record, 'runtime'));
  if (!runtime) return undefined;
  const resolversHash = readProperty(record, 'resolversHash');
  if (typeof resolversHash !== 'string') return undefined;
  return { runtime, resolversHash };
};

export type ValidatedRuntime = Omit<GeneratedGraphqlRuntime, 'models' | 'modelFields'> & {
  readonly graph: ValidatedModelGraph;
};

/** @throws {Error} */
export const prepareRuntime = (
  source: GeneratedGraphqlRuntime,
): { schema: GraphQLSchema; runtime: ValidatedRuntime } => {
  const { models, modelFields, ...rest } = source;
  const graph =
    models === undefined && modelFields === undefined
      ? parseGraphqlModelManifest({}, {})
      : parseGraphqlModelManifest(models, modelFields);
  if (!graph) throw new Error('Invalid GraphQL model manifest; rebuild the endpoint');
  const runtime = { ...rest, graph };
  const schema = buildSchema(runtime.schemaSdl);
  validateGraphqlModelSchema(runtime, schema);
  return { schema, runtime };
};

/** @throws {Error} */
export const buildRuntimeSchema = (source: GeneratedGraphqlRuntime): GraphQLSchema =>
  prepareRuntime(source).schema;
