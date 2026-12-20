import { Injectable } from '@zeltjs/core';
import type { ClassDecoratorFn, MethodDecoratorFn } from '@zeltjs/decorator-metadata';
import { createClassDecorator, createMethodDecorator } from '@zeltjs/decorator-metadata';

export type GraphqlResolverClass = new (...args: never[]) => object;

/** @throws {Error} */
export const indexResolverClasses = (
  resolvers: readonly GraphqlResolverClass[],
): ReadonlyMap<string, GraphqlResolverClass> => {
  const index = new Map<string, GraphqlResolverClass>();
  for (const resolver of resolvers) {
    const previous = index.get(resolver.name);
    if (previous && previous !== resolver)
      throw new Error(`Duplicate GraphQL resolver class name: ${resolver.name}`);
    index.set(resolver.name, resolver);
  }
  return index;
};

// Presence of `schema` distinguishes a schema-first line from a code-first
// one at the endpoint level: each graphql() endpoint independently opts into
// schema-first by passing the generated codegen helper's `schema` export.
export type GqlSchemaRef = {
  readonly sdl: string;
};

export type GraphqlResolverMetadata = {
  kind: 'resolver';
};

const OPERATION_KINDS = [
  'isTypeOf',
  'resolveField',
  'query',
  'mutation',
  'relation',
  'resolveMultiField',
] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];

const operationKind = (value: unknown): OperationKind | undefined =>
  OPERATION_KINDS.find((kind) => kind === value);

export const listOperationDecorators = (method: string, props: readonly object[]) =>
  props.flatMap((prop) => {
    const kind = operationKind(Reflect.get(prop, 'kind'));
    if (!kind) return [];
    const fieldName: unknown = Reflect.get(prop, 'fieldName');
    return [{ kind, fieldName: typeof fieldName === 'string' ? fieldName : method }];
  });

/** @throws {Error} */
export const readOperationDecorator = (
  method: string,
  props: readonly object[],
): { readonly kind: OperationKind; readonly fieldName: string } | undefined => {
  const operations = listOperationDecorators(method, props);
  if (operations.length > 1)
    throw new Error('Only one GraphQL operation decorator is allowed per method');
  return operations[0];
};

export type GraphqlOperationKind = Exclude<OperationKind, 'isTypeOf'>;

export type GraphqlOperationMetadata = {
  readonly kind: GraphqlOperationKind;
  readonly fieldName?: string;
};

const resolverMetadata = new WeakMap<object, GraphqlResolverMetadata>();

export const getResolverMetadata = (
  resolver: GraphqlResolverClass,
): GraphqlResolverMetadata | undefined => resolverMetadata.get(resolver);

/** @throws {E} */
export const Resolver = (): ClassDecoratorFn =>
  createClassDecorator({ kind: 'resolver' } as const, {
    afterApply: (cls) => {
      resolverMetadata.set(cls, { kind: 'resolver' });
      Injectable()(cls);
    },
  });

const createGraphqlOperationDecorator =
  (kind: GraphqlOperationKind) =>
  (fieldName?: string): MethodDecoratorFn =>
    createMethodDecorator<GraphqlOperationMetadata>({
      kind,
      ...(fieldName !== undefined ? { fieldName } : {}),
    });

export const Query = createGraphqlOperationDecorator('query');
export const Mutation = createGraphqlOperationDecorator('mutation');

export const Relation = createGraphqlOperationDecorator('relation');
export const ResolveField = createGraphqlOperationDecorator('resolveField');
export const ResolveMultiField = createGraphqlOperationDecorator('resolveMultiField');
