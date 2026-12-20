import type { GraphQLSchema } from 'graphql';
import { parseGqlScalar } from '../../authoring/scalar/main';
import { bindEnums, parseEnums } from '../enum/main';
import { parseInvocation } from '../invocation/main';
import { readOperationSchema, validateRootBindings } from '../root-operations/main';
import { parseUnionChecks, validateUnionChecks } from '../union/main';
import type { GeneratedGraphqlRuntime, GraphqlPrebuiltEntry } from './manifest.types';
import { parseGraphqlModelManifest } from './model-manifest.lib';
import { validateGraphqlModelSchema } from './model-schema.lib';

const toObject = (value: unknown): object | undefined => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return value;
};

const readProperty = (value: object, key: string): unknown => Reflect.get(value, key);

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
): Pick<GeneratedGraphqlRuntime, 'bindings' | 'schemaSdl' | 'objectFields'> | undefined => {
  const schemaSdl = readProperty(record, 'schemaSdl');
  if (typeof schemaSdl !== 'string') return undefined;
  const bindings = parseGeneratedGraphqlBindings(readProperty(record, 'bindings'));
  if (!bindings) return undefined;
  const objectFields = readProperty(record, 'objectFields');
  if (objectFields === undefined) return { schemaSdl, bindings };
  return objectFields === 'data' ? { schemaSdl, bindings, objectFields } : undefined;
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
  const value = readProperty(record, 'typeChecks');
  if (value === undefined) return runtime;
  const typeChecks = parseUnionChecks(value);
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
  return manifest ? { ...runtime, ...manifest } : undefined;
};

const parseGeneratedGraphqlRuntime = (value: unknown): GeneratedGraphqlRuntime | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const base = parseGeneratedGraphqlRuntimeBase(record);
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

/** @throws {Error} */
export const prepareRuntime = (
  source: GeneratedGraphqlRuntime,
): { schema: GraphQLSchema; runtime: GeneratedGraphqlRuntime } => {
  const schema = readOperationSchema(source.schemaSdl);
  bindEnums(schema, source.enums ?? {});
  const typeChecks = validateUnionChecks(schema, source.typeChecks);
  const runtime: GeneratedGraphqlRuntime = { ...source, typeChecks };
  validateRootBindings(schema, runtime);
  validateGraphqlModelSchema(runtime, schema);
  return { schema, runtime };
};
