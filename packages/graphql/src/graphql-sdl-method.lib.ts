import type { GraphqlArgsSchemaRef } from './analyze-gql-args.lib';
import { extractGraphqlArgsRef } from './analyze-gql-args.lib';
import type { GraphqlOperationMetadata } from './graphql-metadata.lib';
import { readDirectOperationKind } from './graphql-metadata.lib';
import { awaited } from './graphql-model-checker.lib';
import type { ModelResolverInput, ResolverMethodSignature } from './graphql-model-method.lib';
import { findImplementationMethod } from './graphql-model-method.lib';
import { isValidGraphqlFieldName } from './graphql-name.lib';
import type { TsOutputReader } from './graphql-ts-name.lib';
import { matchingOutputTypeNode, unwrapPromiseTypeNode } from './graphql-ts-output-node.lib';

type DirectOperationKind = 'query' | 'mutation' | 'resolveField';

export type DirectMethodEntry = ResolverMethodSignature & {
  readonly resolverName: string;
  readonly methodName: string;
  readonly fieldName: string;
  readonly kind: DirectOperationKind;
  readonly argsSchemaRef: GraphqlArgsSchemaRef | undefined;
};

export const isQueryDataProps = (props: readonly object[]): boolean =>
  props.some((prop) => Reflect.get(prop, 'kind') === 'queryData');

/** @throws {Error} */
const getDirectOperationFromProps = (
  props: readonly object[],
  resolverName: string,
  methodName: string,
): GraphqlOperationMetadata | undefined => {
  const hasModelDecorator = props.some((prop) => {
    const kind: unknown = Reflect.get(prop, 'kind');
    return kind === 'relation' || kind === 'resolveMultiField';
  });
  if (hasModelDecorator) {
    throw new Error(`Unexpected model operation: ${resolverName}.${methodName}`);
  }
  for (const prop of props) {
    const kind = readDirectOperationKind(Reflect.get(prop, 'kind'));
    if (kind) {
      const fieldName: unknown = Reflect.get(prop, 'fieldName');
      return {
        kind,
        ...(typeof fieldName === 'string' ? { fieldName } : {}),
      };
    }
  }
  return undefined;
};

/** @throws {Error} */
const assertDirectOperationKind = (
  kind: GraphqlOperationMetadata['kind'],
  label: string,
): DirectOperationKind => {
  if (kind === 'query' || kind === 'mutation' || kind === 'resolveField') return kind;
  throw new Error(`Unexpected model operation: ${label}`);
};

/** @throws {Error} */
const buildDirectMethodEntry = (
  input: ModelResolverInput,
  methodName: string,
  operation: GraphqlOperationMetadata,
): DirectMethodEntry => {
  const kind = assertDirectOperationKind(operation.kind, `${input.resolver}.${methodName}`);
  const reader = { checker: input.checker, ts: input.ts };
  const method = findImplementationMethod(input.classNode, methodName, reader);
  if (!method) {
    throw new Error(`Cannot locate method signature ${input.resolver}.${methodName}`);
  }
  const { declaration } = method;
  if (declaration.typeParameters && declaration.typeParameters.length > 0) {
    throw new Error(
      `Generic GraphQL resolver method ${input.resolver}.${methodName} cannot be published in GraphQL SDL`,
    );
  }
  const fieldName = operation.fieldName ?? methodName;
  if (!isValidGraphqlFieldName(fieldName)) {
    throw new Error(`Invalid GraphQL field name: ${input.resolver}.${fieldName}`);
  }
  return {
    resolverName: input.resolver,
    methodName,
    fieldName,
    kind,
    ...method,
    argsSchemaRef: extractGraphqlArgsRef(declaration, declaration.getSourceFile(), input.ts),
  };
};

/** @throws {Error} */
const collectDirectMethodsForResolver = (
  input: ModelResolverInput,
  dataOnly: boolean,
): readonly DirectMethodEntry[] => {
  const entries: DirectMethodEntry[] = [];
  for (const method of input.metadata.methods) {
    if (typeof method.name !== 'string') continue;
    if (dataOnly && !isQueryDataProps(method.props)) continue;
    const operation = getDirectOperationFromProps(method.props, input.resolver, method.name);
    if (!operation) continue;
    entries.push(buildDirectMethodEntry(input, method.name, operation));
  }
  return entries;
};

/** @throws {Error} */
export const collectDirectMethods = (
  inputs: readonly ModelResolverInput[],
  modelResolvers: ReadonlySet<string>,
): readonly DirectMethodEntry[] =>
  inputs.flatMap((input) =>
    collectDirectMethodsForResolver(input, modelResolvers.has(input.resolver)),
  );

export const readAwaitedReturn = (method: ResolverMethodSignature, reader: TsOutputReader) => {
  const returnType = awaited(reader.checker.getReturnTypeOfSignature(method.signature), reader);
  const node = unwrapPromiseTypeNode(method.declaration.type, reader);
  const returnNode = matchingOutputTypeNode(node, returnType, reader);
  return { returnType, returnNode };
};
