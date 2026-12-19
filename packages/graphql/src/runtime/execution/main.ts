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
  defaultFieldResolver,
  execute,
  GraphQLError,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLUnionType,
  getNamedType,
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
import type { GraphqlInvocationTracker } from '../execution.errors';
import {
  createGraphqlInvocationTracker,
  guardGraphqlFieldResolver,
  guardGraphqlScalarOutput,
  guardGraphqlSchemaFields,
  guardTypeCheck,
} from '../execution.errors';
import { resolveInvocation } from '../invocation/main';
import type { ValidatedRuntime } from '../prebuilt/main';
import { prepareRuntime } from '../prebuilt/main';
import type { GeneratedGraphqlBinding, GeneratedGraphqlRuntime } from '../prebuilt/manifest.types';
import { typenameOf } from '../union/main';
import { createGraphqlModelExecution } from './model.lib';
import { checkMutationLimit } from './mutation-limit.lib';
import type { OutputProjector } from './output.lib';
import { createOutputProjector } from './output.lib';
import { readOwnEntry } from './record.lib';
import { scalarInput } from './scalar.lib';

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
  readonly outputFor: OutputProjector;
  readonly captured: CapturedContext;
  readonly models: ReturnType<typeof createGraphqlModelExecution>;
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
    const result = captured.run(() =>
      runWithGraphqlArgs(args, () => ({
        value: callResolverMethod(instance, binding.method, positionalArgs),
      })),
    );
    return resolveInvocation(binding, result);
  };
};

const attachRoots = (
  schema: GraphQLSchema,
  roots: ValidatedRuntime['bindings'],
  invoke: InvokeResolver,
): void => {
  for (const [name, bindings] of Object.entries(roots)) {
    const root = schema.getType(name);
    if (!(root instanceof GraphQLObjectType)) continue;
    const fields = root.getFields();
    for (const [key, binding] of Object.entries(bindings)) {
      const field = fields[key];
      if (!field) continue;
      field.resolve = async (
        _parent: unknown,
        args: Readonly<Record<string, unknown>>,
        context: OperationContext,
      ) => {
        const { value } = await invoke(binding, [], args, context.captured);
        const project = context.outputFor(field.type);
        return project ? project(value) : value;
      };
    }
  }
};

const attachModelResolvers = (
  schema: GraphQLSchema,
  models: ValidatedRuntime['graph']['models'],
): void => {
  for (const [name, model] of Object.entries(models)) {
    const type = schema.getType(name);
    if (!(type instanceof GraphQLObjectType)) continue;
    const fields = type.getFields();
    for (const key of model.sources.keys()) {
      const field = fields[key];
      if (!field) continue;
      field.resolve = async (
        parent: unknown,
        args: Readonly<Record<string, unknown>>,
        context: OperationContext,
      ) => {
        const { value, property } = await context.models.resolveField(name, key, parent, args);
        const project = context.outputFor(
          field.type,
          property?.visibility === 'public' ? property.value : undefined,
          `${name}.${key}`,
        );
        return project ? project(value) : value;
      };
    }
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
const attachScalarSerializers = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  captureCallbackErrors: boolean,
): void => {
  for (const type of outputScalars(schema)) {
    const codec = registeredCodec(runtime, type.name);
    const { serialize } = codec;
    if (typeof serialize !== 'function')
      throw new Error(`GraphQL scalar ${type.name} has no serialize`);
    const coerceOutput = (value: unknown): unknown =>
      Reflect.apply(serialize, codec, [scalarInput(value)]);
    type.coerceOutputValue = captureCallbackErrors
      ? guardGraphqlScalarOutput(coerceOutput)
      : coerceOutput;
  }
};

/** @throws {Error} */
const readTypeChecks = (
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
  capture: boolean,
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
    checks.set(name, capture ? guardTypeCheck(check) : check);
  }
  return checks;
};

/**
 * A check tells union members apart; a field typed as the object itself is never re-checked.
 * @throws {Error}
 */
const attachTypeChecks = (
  schema: GraphQLSchema,
  runtime: GeneratedGraphqlRuntime,
  invoke: InvokeResolver,
  capture: boolean,
): void => {
  const checks = readTypeChecks(runtime, invoke, capture);
  for (const type of Object.values(schema.getTypeMap())) {
    if (!(type instanceof GraphQLUnionType)) continue;
    const members = type.getTypes();
    type.resolveType = async (value: unknown, context: OperationContext) => {
      const tag = typenameOf(value);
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
  runtime: ValidatedRuntime,
  invoke: InvokeResolver,
  internal: GraphqlExecutionInternalOptions,
): {
  fieldResolver: (outputFor: OutputProjector) => GraphQLFieldResolver<unknown, unknown>;
  invocations: GraphqlInvocationTracker;
} => {
  const captureCallbackErrors = internal.captureCallbackErrors === true;
  const invocations = createGraphqlInvocationTracker(captureCallbackErrors);

  attachScalarSerializers(schema, runtime, captureCallbackErrors);
  attachTypeChecks(schema, runtime, invoke, captureCallbackErrors);
  attachRoots(schema, runtime.bindings, invoke);
  attachModelResolvers(schema, runtime.graph.models);
  const fieldResolver = (outputFor: OutputProjector) => {
    const resolve: GraphQLFieldResolver<unknown, unknown> = (source, args, context, info) => {
      const project = outputFor(info.returnType);
      if (!project) return defaultFieldResolver(source, args, context, info);
      // GraphQL's default resolver invokes callable properties. Read declared output data without invoking it.
      return source !== null && typeof source === 'object'
        ? project(Reflect.get(source, info.fieldName))
        : undefined;
    };
    return captureCallbackErrors ? guardGraphqlFieldResolver(resolve, invocations.lookup) : resolve;
  };
  if (captureCallbackErrors) guardGraphqlSchemaFields(schema, invocations.lookup);
  return { fieldResolver, invocations };
};

const createOperationContext = (
  runtime: ValidatedRuntime,
  invoke: InvokeResolver,
  captured: CapturedContext,
): OperationContext => ({
  captured,
  outputFor: createOutputProjector(runtime.graph, runtime.isEnumMember),
  models: createGraphqlModelExecution({
    graph: runtime.graph,
    isEnumMember: runtime.isEnumMember,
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
  const callbacks = attachRuntimeCallbacks(schema, runtime, invoke, internal);
  const validationRules = options.validationRules ?? [];
  const allowMultipleMutations = options.allowMultipleMutations === true;

  const executeOperation = async (
    args: ExecutionArgs,
    captured: CapturedContext,
  ): Promise<ExecutionResult> => {
    const error = allowMultipleMutations ? undefined : checkMutationLimit(args);
    if (error) return { errors: [error] };
    const context = createOperationContext(runtime, invoke, captured);
    const finish = callbacks.invocations.track(context);
    const fieldResolver = callbacks.fieldResolver(context.outputFor);
    const result = await execute({ fieldResolver, ...args, schema, contextValue: context });
    return enrichValidationErrors(finish(result));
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
