/**
 * Experimental GraphQL support for Zelt.
 *
 * The runtime manifest shape and generated helper APIs may change before a
 * stable release. Prefer the app-authoring APIs documented in the package
 * README for application code.
 */
export type { StandardSchemaV1 } from '@standard-schema/spec';
export type { StandardSchemaIssue } from './authoring/arguments/main';
export {
  args,
  GraphqlArgsValidationError,
  readGraphqlArgs,
  runWithGraphqlArgs,
  validateGraphqlArgs,
} from './authoring/arguments/main';
export type {
  GqlSchemaRef,
  GraphqlOperationKind,
  GraphqlOperationMetadata,
  GraphqlResolverClass,
  GraphqlResolverMetadata,
} from './authoring/graphql.decorator';
export {
  IsTypeOf,
  Mutation,
  Query,
  Relation,
  ResolveField,
  ResolveMultiField,
  Resolver,
} from './authoring/graphql.decorator';
export type { ID } from './authoring/id.types';
export type { ModelRef } from './authoring/model-ref.types';
export { gqlScalar, isGqlScalar } from './authoring/scalar/main';
export type {
  AnyGqlScalar,
  GqlOutput,
  GqlScalar,
  GqlScalarCodec,
} from './authoring/scalar/scalar.types';
export type {
  CreateGraphqlExecutorOptions,
  ExecuteGraphqlRequestOptions,
  GraphqlExecutor,
  GraphqlRequestPayload,
} from './runtime/execution/main';
export {
  createGraphqlExecutor,
  executeGraphqlRequest,
  graphqlRequestPayloadSchema,
} from './runtime/execution/main';
export { graphqlError } from './runtime/execution.errors';
export type { GraphqlChildOptions, GraphqlOptions } from './runtime/http/graphql.feature';
export { graphql } from './runtime/http/graphql.feature';
export { computeGraphqlPrebuiltHash } from './runtime/prebuilt/fingerprint/main';
export type {
  GeneratedGraphqlBinding,
  GeneratedGraphqlRuntime,
  GraphqlPrebuiltEntry,
  GraphqlRuntimeManifest,
} from './runtime/prebuilt/manifest.types';
