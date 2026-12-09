import type { AnyGqlScalar } from './gql-scalar.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import type { GraphqlModelBinding, GraphqlModelFields, GraphqlModels } from './graphql-model.types';
import { parseGraphqlModelManifest } from './graphql-model-manifest.lib';
import { readProperty, toObject } from './graphql-record.lib';
import type { UnionLiteral, UnionMemberLiterals } from './graphql-type-registry.lib';

export type GeneratedGraphqlBinding = GraphqlModelBinding & {
  readonly modelOutputType?: string;
};

// GeneratedGraphqlRuntime is the runtime manifest consumed by the executor.
// Code-first generation is one producer. Schema-first generation can produce
// the same shape from SDL + resolver bindings.
export type GeneratedGraphqlRuntime = {
  readonly schemaSdl: string;
  readonly bindings: Record<string, Record<string, GeneratedGraphqlBinding>>;
  readonly models?: GraphqlModels;
  readonly modelFields?: GraphqlModelFields;
  readonly enumFields?: Record<string, Record<string, Readonly<Record<string, string>>>>;
  readonly scalarRefs?: Record<
    string,
    { readonly modulePath: string; readonly exportName: string }
  >;
  readonly scalars?: Record<string, AnyGqlScalar>;
  readonly unions?: Record<string, Record<string, readonly string[]>>;
  readonly unionLiterals?: Record<string, Record<string, UnionMemberLiterals>>;
};

export type GraphqlRuntimeManifest = GeneratedGraphqlRuntime;

export type GraphqlPrebuiltEntry = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolversHash: string;
};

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
  const modelOutputType = readProperty(record, 'modelOutputType');
  if (modelOutputType === undefined) return { resolver, method };
  if (typeof modelOutputType !== 'string') return undefined;
  return { resolver, method, modelOutputType };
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

const readUnionLiteral = (value: unknown): UnionLiteral | undefined => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const parseUnionLiteralSet = (entry: unknown): readonly UnionLiteral[] | undefined => {
  // Older manifests store a single non-null literal.
  const values: readonly unknown[] = Array.isArray(entry) ? entry : [entry ?? undefined];
  const literals: UnionLiteral[] = [];
  for (const value of values) {
    const literal = readUnionLiteral(value);
    if (literal === undefined) return undefined;
    literals.push(literal);
  }
  return literals.length > 0 ? literals : undefined;
};

const parseUnionMemberLiterals = (value: unknown): UnionMemberLiterals | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const parsed: [string, readonly UnionLiteral[]][] = [];
  for (const [key, entry] of Object.entries(record)) {
    const literals = parseUnionLiteralSet(entry);
    if (!literals) return undefined;
    parsed.push([key, literals]);
  }
  return Object.fromEntries(parsed);
};

const parseRuntimeUnionLiterals = (
  value: unknown,
): NonNullable<GeneratedGraphqlRuntime['unionLiterals']> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const output: NonNullable<GeneratedGraphqlRuntime['unionLiterals']> = {};
  for (const [typeName, membersValue] of Object.entries(record)) {
    const members = toObject(membersValue);
    if (!members) return undefined;
    output[typeName] = {};
    for (const [memberName, literalsValue] of Object.entries(members)) {
      const literals = parseUnionMemberLiterals(literalsValue);
      if (!literals) return undefined;
      output[typeName][memberName] = literals;
    }
  }
  return output;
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

const addOptionalRuntimeUnionLiterals = (
  runtime: GeneratedGraphqlRuntime,
  record: object,
): GeneratedGraphqlRuntime | undefined => {
  const literalsValue = readProperty(record, 'unionLiterals');
  if (literalsValue === undefined) return runtime;
  const unionLiterals = parseRuntimeUnionLiterals(literalsValue);
  return unionLiterals ? { ...runtime, unionLiterals } : undefined;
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

const OPTIONAL_RUNTIME_PARSERS = [
  addOptionalRuntimeEnumFields,
  addOptionalRuntimeScalarRefs,
  addOptionalRuntimeScalars,
  addOptionalRuntimeUnions,
  addOptionalRuntimeUnionLiterals,
  addOptionalRuntimeModels,
];

const parseGeneratedGraphqlRuntime = (value: unknown): GeneratedGraphqlRuntime | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  let current: GeneratedGraphqlRuntime | undefined = parseGeneratedGraphqlRuntimeBase(record);
  for (const apply of OPTIONAL_RUNTIME_PARSERS) {
    if (!current) return undefined;
    current = apply(current, record);
  }
  return current;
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
