import type { CapturedContext } from '@zeltjs/core';
import { captureContext, runInContext } from '@zeltjs/core';
import type {
  ExecutionArgs,
  ExecutionResult,
  GraphQLFieldResolver,
  GraphQLSchema,
  ValidationRule,
} from 'graphql';
import {
  defaultTypeResolver,
  execute,
  GraphQLError,
  GraphQLObjectType,
  GraphQLScalarType,
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isSpecifiedScalarType,
  parse,
  specifiedRules,
  validate,
} from 'graphql';
import {
  GRAPHQL_ARGS_VALIDATION_FAILED,
  GraphqlArgsValidationError,
  runWithGraphqlArgs,
} from '../../authoring/arguments/main';
import type { GraphqlResolverClass } from '../../authoring/graphql.decorator';
import { indexResolverClasses } from '../../authoring/graphql.decorator';
import {
  guardGraphqlFieldResolver,
  guardGraphqlSchemaCallbacks,
  markGraphqlArgumentInputErrors,
} from '../execution.errors';
import { observeNativePromise, resolveInvocation } from '../invocation/main';
import type { GraphqlModelField, GraphqlModels } from '../model.types';
import { prepareRuntime } from '../prebuilt/main';
import type { GeneratedGraphqlBinding, GeneratedGraphqlRuntime } from '../prebuilt/manifest.types';
import { TAG } from '../union/main';
import { createGraphqlModelExecution } from './model.lib';
import { checkMutationLimit } from './mutation-limit.lib';
import type { OutputProjector } from './output.lib';
import { createOutputProjector, outputData, readOutputProperty } from './output.lib';
import { readOwnEntry } from './record.lib';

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
  readonly validationRules?: readonly ValidationRule[];
  /** Allow more than one root mutation field in a request. Defaults to false. */
  readonly allowMultipleMutations?: boolean;
};

export type GraphqlExecutionInternalOptions = {
  readonly captureCallbackErrors?: boolean;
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

type OperationContext = {
  readonly captured: CapturedContext;
  readonly models: ReturnType<typeof createGraphqlModelExecution>;
  readonly outputFor: OutputProjector;
};

/** @throws {Error} */
const findResolverClass = (
  resolvers: ReadonlyMap<string, GraphqlResolverClass>,
  binding: GeneratedGraphqlBinding,
): GraphqlResolverClass => {
  const resolver = resolvers.get(binding.resolver);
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

const loadInstance = async (
  resolve: CreateGraphqlExecutorOptions['resolveResolver'],
  resolver: GraphqlResolverClass,
) => {
  const value = resolve(resolver);
  return { instance: observeNativePromise(value) ? await value : value };
};

/** @throws {Error} */
const createResolverInvoker = (options: CreateGraphqlExecutorOptions): InvokeResolver => {
  const classes = indexResolverClasses(options.resolvers);
  const resolverCache = new Map<GraphqlResolverClass, ReturnType<typeof loadInstance>>();
  return async (binding, positionalArgs, args, captured) => {
    const resolverClass = findResolverClass(classes, binding);
    let pending = resolverCache.get(resolverClass);
    if (!pending) {
      pending = loadInstance(options.resolveResolver, resolverClass);
      resolverCache.set(resolverClass, pending);
    }
    const { instance } = await pending.catch((error: unknown) => {
      if (resolverCache.get(resolverClass) === pending) resolverCache.delete(resolverClass);
      throw error;
    });
    return captured.run(() =>
      runWithGraphqlArgs(args, () =>
        resolveInvocation(binding, {
          value: callResolverMethod(instance, binding.method, positionalArgs),
        }),
      ),
    );
  };
};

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
  modelField: GraphqlModelField | undefined,
  outputType: import('graphql').GraphQLOutputType,
): BoundFieldResolver => {
  const isRoot = typeName === 'Query' || typeName === 'Mutation';
  return async (parent, args, context) => {
    if (modelField?.kind === 'query') {
      return context.models.resolveQuery(typeName, fieldName, binding, args);
    }
    if (modelField) {
      return context.models.resolveField(typeName, fieldName, outputData(parent), args);
    }
    const output = context.outputFor(outputType);
    const { value } = await invoke(
      binding,
      isRoot ? [] : [outputData(parent)],
      args,
      context.captured,
    );
    if (binding.resultMode === undefined && output.read === 'default')
      return output.project(await value);
    return output.project(value);
  };
};

const attachTypeBindings = (
  type: GraphQLObjectType,
  bindings: Readonly<Record<string, GeneratedGraphqlBinding>>,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
): void => {
  const fields = type.getFields();
  const modelFields = readOwnEntry(runtime.modelFields, type.name);
  for (const [fieldName, binding] of Object.entries(bindings)) {
    const field = fields[fieldName];
    if (!field) continue;
    field.resolve = createBoundFieldResolver(
      binding,
      type.name,
      fieldName,
      invoke,
      readOwnEntry(modelFields, fieldName),
      field.type,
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
    if (type instanceof GraphQLObjectType) attachPropertyResolvers(type, model.properties);
  }
};

const attachPropertyResolvers = (
  type: GraphQLObjectType,
  properties: GraphqlModels[string]['properties'],
): void => {
  const graphqlFields = type.getFields();
  for (const { name } of properties) {
    const field = graphqlFields[name];
    if (!field || field.resolve || name === 'id') continue;
    field.resolve = async (
      parent: unknown,
      args: Readonly<Record<string, unknown>>,
      context: OperationContext,
    ) => context.models.resolveField(type.name, name, outputData(parent), args);
  }
};

/** @throws {Error} */
const registeredCodec = (runtime: GeneratedGraphqlRuntime, name: string) => {
  const scalar = readOwnEntry(runtime.scalars, name);
  if (scalar?.name !== name)
    throw new Error(`GraphQL scalar ${name} has no codec; add it to graphql({ scalars })`);
  return scalar.codec;
};

const outputScalars = (schema: GraphQLSchema): Set<GraphQLScalarType> => {
  const scalars = new Set<GraphQLScalarType>();
  for (const owner of Object.values(schema.getTypeMap())) {
    if (!(owner instanceof GraphQLObjectType) && !isInterfaceType(owner)) continue;
    for (const field of Object.values(owner.getFields())) {
      const type = getNamedType(field.type);
      if (type instanceof GraphQLScalarType && !isSpecifiedScalarType(type)) scalars.add(type);
    }
  }
  return scalars;
};

/** @throws {Error} */
const attachScalarSerializers = (schema: GraphQLSchema, runtime: GeneratedGraphqlRuntime): void => {
  for (const type of outputScalars(schema)) {
    const codec = registeredCodec(runtime, type.name);
    const { serialize } = codec;
    if (typeof serialize !== 'function')
      throw new Error(`GraphQL scalar ${type.name} has no serialize`);
    type.coerceOutputValue = (value: unknown): unknown =>
      Reflect.apply(serialize, codec, [outputData(value)]);
  }
};

/** @throws {Error} */
const readTypeChecks = (
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
): ReadonlyMap<string, (value: unknown, context: OperationContext) => Promise<boolean>> => {
  const checks = new Map<string, (value: unknown, context: OperationContext) => Promise<boolean>>();
  for (const [name, binding] of Object.entries(runtime.typeChecks ?? {})) {
    if (binding === 'typename') continue;
    /** @throws {Error} */
    const check = async (value: unknown, context: OperationContext) => {
      const { value: matched } = await invoke(binding, [value], {}, context.captured);
      if (typeof matched !== 'boolean')
        throw new Error(`@IsTypeOf for ${name} must return boolean`);
      return matched;
    };
    checks.set(name, check);
  }
  return checks;
};

/** @throws {Error} */
const attachAbstractTypeResolvers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
): void => {
  const checks = readTypeChecks(runtime, invoke);
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isAbstractType(type)) continue;
    if (isInterfaceType(type)) {
      type.resolveType = (source, context, info, abstractType) =>
        defaultTypeResolver(outputData(source), context, info, abstractType);
      continue;
    }
    const members = type.getTypes();
    type.resolveType = async (source: unknown, context: OperationContext) => {
      const value = outputData(source);
      const tag = readOutputProperty(value, TAG);
      if (typeof tag === 'string') return tag;
      for (const member of members) {
        const check = checks.get(member.name);
        if (check && (await check(value, context))) return member.name;
      }
      return undefined;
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
    extensions: { code: GRAPHQL_ARGS_VALIDATION_FAILED, issues: original.issues },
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

/** @throws {Error} */
const attachRuntimeCallbacks = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
  captureCallbackErrors: boolean,
): ((outputFor: OutputProjector) => GraphQLFieldResolver<unknown, unknown>) => {
  attachScalarSerializers(schema, runtime);
  attachAbstractTypeResolvers(schema, runtime, invoke);
  attachBindingResolvers(schema, runtime, invoke);
  attachModelPropertyResolvers(schema, runtime);
  if (captureCallbackErrors) guardGraphqlSchemaCallbacks(schema);
  return (outputFor: OutputProjector) => {
    const resolve: GraphQLFieldResolver<unknown, unknown> = (parent, args, context, info) => {
      const source = outputData(parent);
      const output = outputFor(info.returnType);
      const field = readOutputProperty(source, info.fieldName);
      if (
        runtime.objectFields === 'data' ||
        output.read === 'property' ||
        typeof field !== 'function'
      )
        return output.project(field);
      const result: unknown = Reflect.apply(field, source, [args, context, info]);
      return observeNativePromise(result)
        ? Promise.resolve(result).then(output.project)
        : output.project(result);
    };
    return captureCallbackErrors ? guardGraphqlFieldResolver(resolve) : resolve;
  };
};

const createOperationContext = (
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
  captured: CapturedContext,
): OperationContext => ({
  captured,
  outputFor: createOutputProjector(),
  models: createGraphqlModelExecution({
    models: runtime.models ?? {},
    modelFields: runtime.modelFields ?? {},
    bindings: runtime.bindings,
    invoke: (binding, positional, fieldArgs) => invoke(binding, positional, fieldArgs, captured),
  }),
});

/** Builds a schema once while keeping model caches local to each operation.
 * @throws {Error} from model-schema.lib.ts:validateGraphqlModelSchema
 */
export const createGraphqlExecution = (
  options: CreateGraphqlExecutorOptions,
  internal: GraphqlExecutionInternalOptions = {},
): GraphqlExecution => {
  const { schema, runtime } = prepareRuntime(options.runtime);
  const invoke = createResolverInvoker(options);
  const capture = internal.captureCallbackErrors === true;
  const resolveFields = attachRuntimeCallbacks(schema, runtime, invoke, capture);
  const validationRules = options.validationRules ?? [];
  const allowMultipleMutations = options.allowMultipleMutations === true;

  const executeOperation = async (
    args: ExecutionArgs,
    captured: CapturedContext,
  ): Promise<ExecutionResult> => {
    const error = allowMultipleMutations ? undefined : checkMutationLimit(args);
    if (error) return { errors: [error] };
    const context = createOperationContext(runtime, invoke, captured);
    const fieldResolver = resolveFields(context.outputFor);
    const result = await execute({ fieldResolver, ...args, schema, contextValue: context });
    return enrichValidationErrors(
      capture ? markGraphqlArgumentInputErrors(result, args.document) : result,
    );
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
 * @throws {Error} from model-schema.lib.ts:validateGraphqlModelSchema
 */
export const createGraphqlExecutor = (options: CreateGraphqlExecutorOptions): GraphqlExecutor =>
  createGraphqlExecution(options).request;

// Single-shot convenience API: builds the schema on every call. Use
// createGraphqlExecutor() and reuse the executor for repeated execution.
/** @throws {Error} */
export const executeGraphqlRequest = async (
  options: ExecuteGraphqlRequestOptions,
): Promise<ExecutionResult> => createGraphqlExecutor(options)(options.request);
