import type { GraphQLSchema } from 'graphql';
import { parseGqlScalar } from '../../authoring/scalar/main';
import { bindEnums, parseEnums } from '../enum/main';
import { parseInvocation } from '../invocation/main';
import type { ValidatedModelGraph } from '../model-contract/main';
import { parseReferenceTypes, validateReferenceTypes } from '../references/main';
import { readOperationSchema, validateRootBindings } from '../root-operations/main';
import { parseUnionChecks, validateUnionChecks } from '../union/main';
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

const parseInvocations = (raw: unknown): Record<string, GeneratedGraphqlBinding> | undefined => {
  const fields = toObject(raw);
  if (!fields) return undefined;
  const entries: [string, GeneratedGraphqlBinding][] = [];
  for (const [name, value] of Object.entries(fields)) {
    const binding = parseInvocation(value);
    if (!binding) return undefined;
    entries.push([name, binding]);
  }
  return Object.fromEntries(entries);
};

const parseGeneratedGraphqlBindings = (
  value: unknown,
): GeneratedGraphqlRuntime['bindings'] | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: GeneratedGraphqlRuntime['bindings'] = {};
  for (const [typeName, fieldsValue] of Object.entries(record)) {
    if (typeName !== 'Query' && typeName !== 'Mutation') return undefined;
    const fields = parseInvocations(fieldsValue);
    if (!fields) return undefined;
    output[typeName] = fields;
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
): Pick<GeneratedGraphqlRuntime, 'bindings' | 'schemaSdl' | 'referenceTypes'> | undefined => {
  const schemaSdl = readProperty(record, 'schemaSdl');
  if (typeof schemaSdl !== 'string') return undefined;
  const bindings = parseGeneratedGraphqlBindings(readProperty(record, 'bindings'));
  if (!bindings) return undefined;
  const raw = readProperty(record, 'referenceTypes');
  if (raw === undefined) return { schemaSdl, bindings };
  const referenceTypes = parseReferenceTypes(raw);
  return referenceTypes ? { schemaSdl, bindings, referenceTypes } : undefined;
};

const parseOutputBindings = (record: object): GeneratedGraphqlRuntime | undefined => {
  const base = parseGeneratedGraphqlRuntimeBase(record);
  if (!base) return undefined;
  const objectFields = readProperty(record, 'objectFields');
  if (objectFields === undefined) return base;
  return objectFields === 'data' ? { ...base, objectFields } : undefined;
};

const addOptionalRuntimeEnums = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const enumsValue = readProperty(record, 'enums');
  if (enumsValue === undefined) return runtime;
  const enums = parseEnums(enumsValue);
  return enums ? { ...runtime, enums } : undefined;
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
  const typeChecks = parseUnionChecks(raw);
  return typeChecks ? { ...runtime, typeChecks } : undefined;
};

const addOptionalRuntimeModels = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const models = readProperty(record, 'models');
  const modelFields = readProperty(record, 'modelFields');
  if (models === undefined && modelFields === undefined) return runtime;
  const manifest = parseGraphqlModelManifest(models, modelFields);
  if (!manifest) return undefined;
  return { ...runtime, models: manifest.models, modelFields: manifest.modelFields };
};

const parseGeneratedGraphqlRuntime = (value: unknown): GeneratedGraphqlRuntime | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const base = parseOutputBindings(record);
  if (!base) return undefined;
  const withEnums = addOptionalRuntimeEnums(base, record);
  if (!withEnums) return undefined;
  const withScalars = addOptionalRuntimeScalars(withEnums, record);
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
  const bindings = parseGeneratedGraphqlBindings(rest.bindings);
  if (!bindings) throw new Error('Invalid GraphQL root binding; rebuild the endpoint');
  const schema = readOperationSchema(rest.schemaSdl);
  bindEnums(schema, rest.enums ?? {});
  const runtime = {
    ...rest,
    bindings,
    graph,
    typeChecks: validateUnionChecks(schema, rest.typeChecks),
  };
  validateGraphqlModelSchema(graph, schema);
  validateReferenceTypes(schema, graph, runtime.referenceTypes);
  validateRootBindings(schema, { bindings });
  return { schema, runtime };
};

/** @throws {Error} */
export const buildRuntimeSchema = (source: GeneratedGraphqlRuntime): GraphQLSchema =>
  prepareRuntime(source).schema;
