import type { GraphQLSchema } from 'graphql';
import { buildSchema } from 'graphql';
import { parseGqlScalar } from '../../authoring/scalar/main';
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

const parseGeneratedGraphqlBinding = (value: unknown): GeneratedGraphqlBinding | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const resolver = readProperty(record, 'resolver');
  const method = readProperty(record, 'method');
  if (typeof resolver !== 'string' || typeof method !== 'string') return undefined;
  return { resolver, method };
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
      const binding = parseGeneratedGraphqlBinding(bindingValue);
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

const parseRuntimeScalarRefs = (
  value: unknown,
): NonNullable<GeneratedGraphqlRuntime['scalarRefs']> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: NonNullable<GeneratedGraphqlRuntime['scalarRefs']> = {};
  for (const [typeName, refValue] of Object.entries(record)) {
    const ref = toObject(refValue);
    if (!ref) return undefined;
    const modulePath = readProperty(ref, 'modulePath');
    const exportName = readProperty(ref, 'exportName');
    if (typeof modulePath !== 'string' || typeof exportName !== 'string') return undefined;
    output[typeName] = { modulePath, exportName };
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

const parseStringArray = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  return value.every((entry) => typeof entry === 'string') ? value : undefined;
};

const parseRuntimeUnions = (
  value: unknown,
): NonNullable<GeneratedGraphqlRuntime['unions']> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: NonNullable<GeneratedGraphqlRuntime['unions']> = {};
  for (const [typeName, membersValue] of Object.entries(record)) {
    const members = toObject(membersValue);
    if (!members) return undefined;
    output[typeName] = {};
    for (const [memberName, fieldsValue] of Object.entries(members)) {
      const fields = parseStringArray(fieldsValue);
      if (!fields) return undefined;
      output[typeName][memberName] = fields;
    }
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

const addOptionalRuntimeScalarRefs = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const scalarRefsValue = readProperty(record, 'scalarRefs');
  if (scalarRefsValue === undefined) return runtime;
  const scalarRefs = parseRuntimeScalarRefs(scalarRefsValue);
  return scalarRefs ? { ...runtime, scalarRefs } : undefined;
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

const addOptionalRuntimeUnions = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const unionsValue = readProperty(record, 'unions');
  if (unionsValue === undefined) return runtime;
  const unions = parseRuntimeUnions(unionsValue);
  return unions ? { ...runtime, unions } : undefined;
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
  const withScalarRefs = addOptionalRuntimeScalarRefs(withEnumFields, record);
  if (!withScalarRefs) return undefined;
  const withScalars = addOptionalRuntimeScalars(withScalarRefs, record);
  if (!withScalars) return undefined;
  const withUnions = addOptionalRuntimeUnions(withScalars, record);
  if (!withUnions) return undefined;
  return addOptionalRuntimeModels(withUnions, record);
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
export const buildRuntimeSchema = (runtime: GeneratedGraphqlRuntime): GraphQLSchema => {
  const schema = buildSchema(runtime.schemaSdl);
  validateGraphqlModelSchema(runtime, schema);
  return schema;
};
