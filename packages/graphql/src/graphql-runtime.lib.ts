import type { CapturedContext } from '@zeltjs/core';
import { captureContext, runInContext } from '@zeltjs/core';
import type { ExecutionArgs, ExecutionResult, GraphQLSchema, ValidationRule } from 'graphql';
import {
  buildSchema,
  execute,
  GraphQLError,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLUnionType,
  parse,
  specifiedRules,
  validate,
} from 'graphql';
import { GraphqlArgsValidationError, runWithGraphqlArgs } from './args.lib';
import type { GraphqlResolverClass } from './graphql-metadata.lib';
import type { GraphqlModelField, GraphqlModels } from './graphql-model.types';
import { createGraphqlModelExecution } from './graphql-model-runtime.lib';
import { validateGraphqlModelSchema } from './graphql-model-schema.lib';
import { readOwnEntry, readProperty, toObject } from './graphql-record.lib';
import type {
  GeneratedGraphqlBinding,
  GeneratedGraphqlRuntime,
} from './graphql-runtime-manifest.lib';
import type { UnionMemberLiterals } from './graphql-type-registry.lib';

export type {
  GeneratedGraphqlBinding,
  GeneratedGraphqlRuntime,
  GraphqlPrebuiltEntry,
  GraphqlRuntimeManifest,
} from './graphql-runtime-manifest.lib';
export { parseGraphqlPrebuiltEntry } from './graphql-runtime-manifest.lib';

// GraphQL over HTTP clients (Apollo, GraphiQL, ...) commonly send explicit
// nulls for variables/operationName; both mean "not specified".
export const graphqlRequestPayloadSchema = {
  query: 'string',
  variables: 'record<string, unknown> | null | undefined',
  operationName: 'string | null | undefined',
} as const;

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

const createBoundFieldResolver = (
  binding: GeneratedGraphqlBinding,
  typeName: string,
  fieldName: string,
  invoke: InvokeResolver,
  enumMapping: Readonly<Record<string, string>> | undefined,
  modelField: GraphqlModelField | undefined,
): BoundFieldResolver => {
  return async (parent, args, context) => {
    if (modelField?.kind === 'query') {
      return context.models.resolveQuery(typeName, fieldName, binding, args);
    }
    if (modelField) {
      return context.models.resolveField(typeName, fieldName, parent, args);
    }
    const isRoot = typeName === 'Query' || typeName === 'Mutation';
    const result = await invoke(binding, isRoot ? [] : [parent], args, context.captured);
    const value = await result.value;
    return enumMapping ? normalizeEnumValue(value, enumMapping) : value;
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
    field.resolve = createBoundFieldResolver(
      binding,
      type.name,
      fieldName,
      invoke,
      readOwnEntry(enumFields, fieldName),
      readOwnEntry(modelFields, fieldName),
    );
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

const hasAllFields = (value: object, fields: readonly string[]): boolean =>
  fields.every((field) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    if (!descriptor) return false;
    const fieldValue: unknown = descriptor.get ? Reflect.get(value, field) : descriptor.value;
    return fieldValue !== undefined;
  });

const hasLiterals = (value: object, literals: UnionMemberLiterals | undefined): boolean => {
  if (!literals) return true;
  return Object.entries(literals).every(([field, allowed]) => {
    if (Object.getOwnPropertyDescriptor(value, field) === undefined) return false;
    const fieldValue: unknown = Reflect.get(value, field);
    return allowed.some((literal) => literal === fieldValue);
  });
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
