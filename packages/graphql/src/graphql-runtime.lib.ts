import type { CapturedContext } from '@zeltjs/core';
import { captureContext, runInContext } from '@zeltjs/core';
import type {
  ExecutionArgs,
  ExecutionResult,
  GraphQLOutputType,
  GraphQLSchema,
  ValidationRule,
} from 'graphql';
import {
  buildSchema,
  execute,
  GraphQLError,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLUnionType,
  getNamedType,
  isListType,
  isNonNullType,
  parse,
  specifiedRules,
  validate,
} from 'graphql';
import { GraphqlArgsValidationError, runWithGraphqlArgs } from './args.lib';
import type { AnyGqlScalar } from './gql-scalar.lib';
import { parseGqlScalar } from './gql-scalar.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import type {
  GraphqlModelBinding,
  GraphqlModelField,
  GraphqlModelFields,
  GraphqlModels,
} from './graphql-model.types';
import { parseGraphqlModelManifest } from './graphql-model-manifest.lib';
import {
  createGraphqlModelExecution,
  hydrateModelOutput,
  readModelIdentity,
  resolveModelReferenceResult,
} from './graphql-model-runtime.lib';
import { validateGraphqlModelSchema } from './graphql-model-schema.lib';
import { readOwnEntry } from './graphql-record.lib';

// GraphQL over HTTP clients (Apollo, GraphiQL, ...) commonly send explicit
// nulls for variables/operationName; both mean "not specified".
export const graphqlRequestPayloadSchema = {
  query: 'string',
  variables: 'record<string, unknown> | null | undefined',
  operationName: 'string | null | undefined',
} as const;

export type GeneratedGraphqlBinding = GraphqlModelBinding;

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
  readonly unionLiterals?: Record<
    string,
    Record<string, Readonly<Record<string, string | number | boolean>>>
  >;
};

export type GraphqlRuntimeManifest = GeneratedGraphqlRuntime;

export type GraphqlPrebuiltEntry = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolversHash: string;
};

export type GraphqlRequestPayload = {
  readonly query: string;
  readonly variables?: Readonly<Record<string, unknown>> | null;
  readonly operationName?: string | null;
};

export type CreateGraphqlExecutorOptions = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolvers: readonly GraphqlResolverClass[];
  readonly resolveResolver: (resolver: GraphqlResolverClass) => object | Promise<object>;
  readonly validationRules?: readonly import('graphql').ValidationRule[];
};

export type ExecuteGraphqlRequestOptions = CreateGraphqlExecutorOptions & {
  readonly request: GraphqlRequestPayload;
};

export type GraphqlExecutor = (request: GraphqlRequestPayload) => Promise<ExecutionResult>;

export type GraphqlExecution = {
  readonly schema: GraphQLSchema;
  readonly execute: (args: ExecutionArgs, captured: CapturedContext) => Promise<ExecutionResult>;
  readonly request: GraphqlExecutor;
  readonly validationRules: readonly ValidationRule[];
};

export type GraphqlRuntimeState = {
  readonly execute: GraphqlExecutor;
  readonly execution?: GraphqlExecution;
};

type OperationContext = {
  readonly captured: CapturedContext;
  readonly models: ReturnType<typeof createGraphqlModelExecution>;
};

const runtimeRegistry = new WeakMap<object, GraphqlRuntimeState>();

export const setGraphqlRuntimeState = (controller: object, state: GraphqlRuntimeState): void => {
  runtimeRegistry.set(controller, state);
};

export const getGraphqlRuntimeState = (controller: object): GraphqlRuntimeState | undefined =>
  runtimeRegistry.get(controller);

const _isPlainObject = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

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

const toUnionLiteralValue = (value: unknown): readonly [string | number | boolean] | undefined =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? [value]
    : undefined;

const parseUnionMemberLiterals = (
  value: unknown,
): Readonly<Record<string, string | number | boolean>> | undefined => {
  const record = toObject(value);
  if (!record) return undefined;
  const entries = Object.entries(record);
  const parsed: [string, string | number | boolean][] = [];
  for (const [key, entry] of entries) {
    const literal = toUnionLiteralValue(entry);
    if (!literal) return undefined;
    parsed.push([key, literal[0]]);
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
] as const;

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

/** @throws {Error} */
const findResolverClass = (
  resolvers: readonly GraphqlResolverClass[],
  binding: GeneratedGraphqlBinding,
): GraphqlResolverClass => {
  const resolver = resolvers.find((candidate) => candidate.name === binding.resolver);
  if (!resolver) {
    throw new Error(`GraphQL resolver class not found: ${binding.resolver}`);
  }
  return resolver;
};

/** @throws {Error} */
const callResolverMethod = (
  instance: object,
  methodName: string,
  args: readonly unknown[],
): unknown => {
  const method: unknown = Reflect.get(instance, methodName);
  if (typeof method !== 'function') {
    throw new Error(`GraphQL resolver method not found: ${methodName}`);
  }
  return Reflect.apply(method, instance, [...args]);
};

type InvokeResolver = (
  binding: GeneratedGraphqlBinding,
  positionalArgs: readonly unknown[],
  args: Readonly<Record<string, unknown>>,
  captured: CapturedContext,
) => Promise<{ readonly value: unknown }>;

const createResolverInvoker = (options: CreateGraphqlExecutorOptions): InvokeResolver => {
  const resolverCache = new Map<GraphqlResolverClass, Promise<object>>();
  return async (binding, positionalArgs, args, captured) => {
    const resolverClass = findResolverClass(options.resolvers, binding);
    let pending = resolverCache.get(resolverClass);
    if (!pending) {
      pending = Promise.resolve(options.resolveResolver(resolverClass));
      resolverCache.set(resolverClass, pending);
    }
    const instance = await pending.catch((error: unknown) => {
      if (resolverCache.get(resolverClass) === pending) resolverCache.delete(resolverClass);
      throw error;
    });
    return captured.run(() =>
      runWithGraphqlArgs(args, () => ({
        value: callResolverMethod(instance, binding.method, positionalArgs),
      })),
    );
  };
};

// Unknown strings fall through unchanged so GraphQL reports the actual
// unrepresentable value instead of an opaque null/undefined error.
const normalizeEnumScalar = (value: unknown, mapping: Readonly<Record<string, string>>): unknown =>
  typeof value === 'string' ? (mapping[value] ?? value) : value;

const normalizeEnumValue = (value: unknown, mapping: Readonly<Record<string, string>>): unknown =>
  Array.isArray(value)
    ? value.map((element: unknown) => normalizeEnumValue(element, mapping))
    : normalizeEnumScalar(value, mapping);

type BoundFieldResolver = (
  parent: unknown,
  args: Readonly<Record<string, unknown>>,
  context: OperationContext,
) => Promise<unknown>;

const isListOutputType = (outputType: GraphQLOutputType): boolean =>
  isListType(isNonNullType(outputType) ? outputType.ofType : outputType);

const hasModelOutputTarget = (
  outputType: GraphQLOutputType,
  models: GraphqlModels | undefined,
): boolean => {
  const named = getNamedType(outputType);
  return named instanceof GraphQLObjectType && readOwnEntry(models, named.name) !== undefined;
};

type BoundFieldOptions = {
  readonly binding: GeneratedGraphqlBinding;
  readonly typeName: string;
  readonly fieldName: string;
  readonly outputType: GraphQLOutputType;
  readonly hydratesModel: boolean;
  readonly invoke: InvokeResolver;
  readonly enumMapping: Readonly<Record<string, string>> | undefined;
  readonly modelField: GraphqlModelField | undefined;
};

/** @throws {Error} */
const resolveDirectBoundField = async (
  opts: BoundFieldOptions,
  isList: boolean,
  parent: unknown,
  args: Readonly<Record<string, unknown>>,
  context: OperationContext,
): Promise<unknown> => {
  const isRoot = opts.typeName === 'Query' || opts.typeName === 'Mutation';
  const result = await opts.invoke(opts.binding, isRoot ? [] : [parent], args, context.captured);
  if (opts.hydratesModel) {
    const resolved = await resolveModelReferenceResult(result, isList);
    return hydrateModelOutput(resolved.value, opts.outputType);
  }
  const value = await result.value;
  return opts.enumMapping ? normalizeEnumValue(value, opts.enumMapping) : value;
};

const createBoundFieldResolver = (opts: BoundFieldOptions): BoundFieldResolver => {
  const { binding, typeName, fieldName, enumMapping, modelField } = opts;
  const isList = isListOutputType(opts.outputType);
  return async (parent, args, context) => {
    if (modelField?.kind === 'query') {
      return context.models.resolveQuery(typeName, fieldName, binding, args);
    }
    if (modelField) {
      const value = await context.models.resolveField(typeName, fieldName, parent, args);
      return enumMapping ? normalizeEnumValue(value, enumMapping) : value;
    }
    return resolveDirectBoundField(opts, isList, parent, args, context);
  };
};

const attachTypeBindings = (
  type: GraphQLObjectType,
  bindings: Readonly<Record<string, GeneratedGraphqlBinding>>,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
): void => {
  const fields = type.getFields();
  const enumFields = readOwnEntry(runtime.enumFields, type.name);
  const modelFields = readOwnEntry(runtime.modelFields, type.name);
  for (const [fieldName, binding] of Object.entries(bindings)) {
    const field = fields[fieldName];
    if (!field) continue;
    const modelField = readOwnEntry(modelFields, fieldName);
    field.resolve = createBoundFieldResolver({
      binding,
      typeName: type.name,
      fieldName,
      outputType: field.type,
      hydratesModel: !modelField && hasModelOutputTarget(field.type, runtime.models),
      invoke,
      enumMapping: readOwnEntry(enumFields, fieldName),
      modelField,
    });
  }
};

const attachBindingResolvers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
): void => {
  for (const [typeName, bindings] of Object.entries(runtime.bindings)) {
    const type = schema.getType(typeName);
    if (type instanceof GraphQLObjectType) attachTypeBindings(type, bindings, runtime, invoke);
  }
};

/**
 * Supplied model properties have no binding, yet GraphQL parents carry only the id, so they are
 * read through the operation, which calls the provider only once a selection needs it.
 */
const attachModelPropertyResolvers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
): void => {
  for (const [typeName, model] of Object.entries(runtime.models ?? {})) {
    const type = schema.getType(typeName);
    if (type instanceof GraphQLObjectType)
      attachPropertyResolvers(type, model.properties, readOwnEntry(runtime.enumFields, typeName));
  }
};

const attachPropertyResolvers = (
  type: GraphQLObjectType,
  properties: GraphqlModels[string]['properties'],
  enumFields: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined,
): void => {
  const graphqlFields = type.getFields();
  const idField = graphqlFields['id'];
  if (idField && !idField.resolve) {
    idField.resolve = (parent: unknown) => readModelIdentity(parent);
  }
  for (const { name } of properties) {
    const field = graphqlFields[name];
    if (!field || field.resolve || name === 'id') continue;
    const mapping = readOwnEntry(enumFields, name);
    field.resolve = async (
      parent: unknown,
      args: Readonly<Record<string, unknown>>,
      context: OperationContext,
    ) => {
      const value = await context.models.resolveField(type.name, name, parent, args);
      return mapping ? normalizeEnumValue(value, mapping) : value;
    };
  }
};

const readFieldProperty = (parent: unknown, fieldName: string): unknown => {
  const record = toObject(parent);
  return record ? readProperty(record, fieldName) : undefined;
};

const attachTypeModelOutputHydration = (type: GraphQLObjectType, models: GraphqlModels): void => {
  for (const [fieldName, field] of Object.entries(type.getFields())) {
    if (field.resolve || !hasModelOutputTarget(field.type, models)) continue;
    const isList = isListOutputType(field.type);
    const outputType = field.type;
    field.resolve = async (parent: unknown) => {
      const resolved = await resolveModelReferenceResult(
        { value: readFieldProperty(parent, fieldName) },
        isList,
      );
      return hydrateModelOutput(resolved.value, outputType);
    };
  }
};

const attachModelOutputHydration = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
): void => {
  if (!runtime.models || Object.keys(runtime.models).length === 0) return;
  for (const [typeName, type] of Object.entries(schema.getTypeMap())) {
    if (typeName.startsWith('__') || !(type instanceof GraphQLObjectType)) continue;
    attachTypeModelOutputHydration(type, runtime.models);
  }
};

const resolveEnumFieldValue = (
  parent: unknown,
  fieldName: string,
  mapping: Readonly<Record<string, string>>,
): unknown => {
  const record = toObject(parent);
  if (!record) return undefined;
  return normalizeEnumValue(readProperty(record, fieldName), mapping);
};

const attachEnumFieldResolvers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
): void => {
  for (const [typeName, fields] of Object.entries(runtime.enumFields ?? {})) {
    const type = schema.getType(typeName);
    if (!(type instanceof GraphQLObjectType)) continue;

    const graphqlFields = type.getFields();
    for (const [fieldName, mapping] of Object.entries(fields)) {
      const field = graphqlFields[fieldName];
      if (!field || field.resolve) continue;
      field.resolve = (parent: unknown) => resolveEnumFieldValue(parent, fieldName, mapping);
    }
  }
};

const attachScalarSerializers = (schema: GraphQLSchema, runtime: GeneratedGraphqlRuntime): void => {
  for (const [typeName, scalar] of Object.entries(runtime.scalars ?? {})) {
    const type = schema.getType(typeName);
    if (!(type instanceof GraphQLScalarType)) continue;
    const serialize = scalar.codec.serialize;
    if (typeof serialize !== 'function') continue;
    type.coerceOutputValue = (value: unknown) => Reflect.apply(serialize, scalar.codec, [value]);
  }
};

const hasOwnKey = (value: object, key: string): boolean =>
  Object.getOwnPropertyDescriptor(value, key) !== undefined;

const hasAllFields = (value: object, fields: readonly string[]): boolean =>
  fields.every((field) => hasOwnKey(value, field));

const hasLiterals = (
  value: object,
  literals: Readonly<Record<string, string | number | boolean>> | undefined,
): boolean => {
  if (!literals) return true;
  return Object.entries(literals).every(
    ([field, expected]) => hasOwnKey(value, field) && Reflect.get(value, field) === expected,
  );
};

const attachUnionResolvers = (schema: GraphQLSchema, runtime: GeneratedGraphqlRuntime): void => {
  for (const [typeName, members] of Object.entries(runtime.unions ?? {})) {
    const type = schema.getType(typeName);
    if (!(type instanceof GraphQLUnionType)) continue;
    const memberLiterals = readOwnEntry(runtime.unionLiterals, typeName);
    type.resolveType = (value) => {
      const record = toObject(value);
      if (!record) {
        throw new Error(`GraphQL union ${typeName} value must be an object`);
      }
      const matches = Object.entries(members).filter(
        ([memberName, fields]) =>
          hasAllFields(record, fields) &&
          hasLiterals(record, readOwnEntry(memberLiterals, memberName)),
      );
      if (matches.length !== 1) {
        throw new Error(
          `GraphQL union ${typeName} could not resolve exactly one member for value fields: ${Object.keys(
            record,
          ).join(', ')}`,
        );
      }
      return matches[0]?.[0];
    };
  }
};

const toValidationGraphqlError = (
  error: GraphQLError,
  original: GraphqlArgsValidationError,
): GraphQLError =>
  new GraphQLError(error.message, {
    nodes: error.nodes ?? null,
    source: error.source ?? null,
    positions: error.positions ?? null,
    path: error.path ?? null,
    originalError: original,
    extensions: { code: 'GRAPHQL_ARGS_VALIDATION_FAILED', issues: original.issues },
  });

const enrichValidationError = (error: GraphQLError): GraphQLError => {
  const original = error.originalError;
  return original instanceof GraphqlArgsValidationError
    ? toValidationGraphqlError(error, original)
    : error;
};

const enrichValidationErrors = (result: ExecutionResult): ExecutionResult => {
  if (!result.errors?.length) return result;
  return { ...result, errors: result.errors.map(enrichValidationError) };
};

/** Builds a schema once while keeping model caches local to each operation.
 * @throws {Error} from graphql-model-schema.lib.ts:validateGraphqlModelSchema
 */
export const createGraphqlExecution = (options: CreateGraphqlExecutorOptions): GraphqlExecution => {
  const schema = buildSchema(options.runtime.schemaSdl);
  validateGraphqlModelSchema(options.runtime, schema);
  const invoke = createResolverInvoker(options);
  attachScalarSerializers(schema, options.runtime);
  attachUnionResolvers(schema, options.runtime);
  attachBindingResolvers(schema, options.runtime, invoke);
  attachModelPropertyResolvers(schema, options.runtime);
  attachEnumFieldResolvers(schema, options.runtime);
  attachModelOutputHydration(schema, options.runtime);
  const validationRules = options.validationRules ?? [];

  const executeOperation = async (
    args: ExecutionArgs,
    captured: CapturedContext,
  ): Promise<ExecutionResult> => {
    const models = createGraphqlModelExecution({
      models: options.runtime.models ?? {},
      modelFields: options.runtime.modelFields ?? {},
      bindings: options.runtime.bindings,
      invoke: (binding, positional, fieldArgs) => invoke(binding, positional, fieldArgs, captured),
    });
    const context: OperationContext = { captured, models };
    return enrichValidationErrors(await execute({ ...args, schema, contextValue: context }));
  };

  /**
   * @throws {TypeError} from context-key.lib.ts:createContextScope
   */
  const request: GraphqlExecutor = async (payload) => {
    const captured = runInContext(captureContext);
    let document: import('graphql').DocumentNode;
    try {
      document = parse(payload.query);
    } catch (error) {
      if (!(error instanceof GraphQLError)) throw error;
      return { errors: [error] };
    }
    const errors = validate(schema, document, [...specifiedRules, ...validationRules]);
    if (errors.length > 0) return { errors };
    return executeOperation(
      {
        schema,
        document,
        variableValues: payload.variables ?? undefined,
        operationName: payload.operationName ?? undefined,
      },
      captured,
    );
  };
  return { schema, execute: executeOperation, request, validationRules };
};

/**
 * @throws {Error} from graphql-model-schema.lib.ts:validateGraphqlModelSchema
 */
export const createGraphqlExecutor = (options: CreateGraphqlExecutorOptions): GraphqlExecutor =>
  createGraphqlExecution(options).request;

// Single-shot convenience API: builds the schema on every call. Use
// createGraphqlExecutor() and reuse the executor for repeated execution.
/** @throws {Error} */
export const executeGraphqlRequest = async (
  options: ExecuteGraphqlRequestOptions,
): Promise<ExecutionResult> => createGraphqlExecutor(options)(options.request);
