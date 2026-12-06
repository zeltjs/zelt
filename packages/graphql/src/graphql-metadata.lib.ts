import type { AnyGqlScalar } from './gql-scalar.lib';

export type GraphqlResolverClass = new (...args: never[]) => object;

// Presence of `schema` distinguishes a schema-first line from a code-first
// one at the endpoint level: each graphql() endpoint independently opts into
// schema-first by passing the generated codegen helper's `schema` export.
export type GqlSchemaRef = {
  readonly sdl: string;
};

export type GraphqlResolverMetadata = {
  kind: 'resolver';
};

export type GraphqlOperationKind =
  | 'query'
  | 'queryData'
  | 'mutation'
  | 'resolveField'
  | 'relation'
  | 'resolveMultiField';

export type GraphqlOperationMetadata = {
  readonly kind: GraphqlOperationKind;
  readonly fieldName?: string;
};

export type GraphqlControllerMetadata = {
  readonly key: string;
  readonly path: string;
  readonly resolvers: readonly GraphqlResolverClass[];
  readonly scalars: readonly AnyGqlScalar[];
  readonly schema?: GqlSchemaRef;
};

const resolverMetadata = new WeakMap<object, GraphqlResolverMetadata>();
const controllerMetadata = new WeakMap<object, GraphqlControllerMetadata>();

export const setResolverMetadata = (
  resolver: GraphqlResolverClass,
  metadata: GraphqlResolverMetadata,
): void => {
  resolverMetadata.set(resolver, metadata);
};

export const getResolverMetadata = (
  resolver: GraphqlResolverClass,
): GraphqlResolverMetadata | undefined => resolverMetadata.get(resolver);

export const setGraphqlControllerMetadata = (
  controller: object,
  metadata: GraphqlControllerMetadata,
): void => {
  controllerMetadata.set(controller, metadata);
};

export const getGraphqlControllerMetadata = (
  controller: object,
): GraphqlControllerMetadata | undefined => controllerMetadata.get(controller);

/** Maps direct-value operations to their GraphQL execution kind. */
export const readDirectOperationKind = (
  kind: unknown,
): 'query' | 'mutation' | 'resolveField' | undefined => {
  if (kind === 'queryData') return 'query';
  if (kind === 'query' || kind === 'mutation' || kind === 'resolveField') return kind;
  return undefined;
};
