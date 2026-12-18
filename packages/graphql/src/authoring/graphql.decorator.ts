import { Injectable } from '@zeltjs/core';
import type { ClassDecoratorFn, MethodDecoratorFn } from '@zeltjs/decorator-metadata';
import { createClassDecorator, createMethodDecorator } from '@zeltjs/decorator-metadata';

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
  | 'mutation'
  | 'resolveField'
  | 'relation'
  | 'resolveMultiField';

export type GraphqlOperationMetadata = {
  readonly kind: GraphqlOperationKind;
  readonly fieldName?: string;
};

const resolverMetadata = new WeakMap<object, GraphqlResolverMetadata>();

export const getResolverMetadata = (
  resolver: GraphqlResolverClass,
): GraphqlResolverMetadata | undefined => resolverMetadata.get(resolver);

// Decorated classes always construct objects; the afterApply hook only
// widens the instance type to unknown, so this narrowing is safe.
function narrowToResolverClass(cls: new (...args: never[]) => unknown): GraphqlResolverClass;
function narrowToResolverClass(cls: new (...args: never[]) => unknown): unknown {
  return cls;
}

/** @throws {E} */
export const Resolver = (): ClassDecoratorFn =>
  createClassDecorator({ kind: 'resolver' } as const, {
    afterApply: (cls) => {
      resolverMetadata.set(narrowToResolverClass(cls), { kind: 'resolver' });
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
export const ResolveField = createGraphqlOperationDecorator('resolveField');

export const Relation = createGraphqlOperationDecorator('relation');
export const ResolveMultiField = (): MethodDecoratorFn =>
  createGraphqlOperationDecorator('resolveMultiField')();

// Type arguments are erased at runtime. Codegen reads the marker from the decorator expression.
type TypeCheck<T> = MethodDecoratorFn & { readonly __zeltGraphqlIsTypeOf?: T };
export const TYPE_CHECK_MARKER: keyof TypeCheck<object> = '__zeltGraphqlIsTypeOf';
/** @throws {E} */
export const IsTypeOf = <T extends object>(): TypeCheck<T> =>
  createMethodDecorator({ kind: 'isTypeOf' } as const);
