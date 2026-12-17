import type {
  DocumentNode,
  ExecutionArgs,
  FieldNode,
  FragmentDefinitionNode,
  FragmentSpreadNode,
  GraphQLObjectType,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionSetNode,
} from 'graphql';
import { GraphQLError, getOperationAST, isTypeSubTypeOf, Kind } from 'graphql';

const takeFragment = (
  selection: FragmentSpreadNode | InlineFragmentNode,
  fragments: Map<string, FragmentDefinitionNode>,
) => {
  if (selection.kind === Kind.INLINE_FRAGMENT) return selection;
  const name = selection.name.value;
  const fragment = fragments.get(name);
  fragments.delete(name);
  return fragment;
};

const rootFragmentSelection = (options: {
  readonly fragment: FragmentDefinitionNode | InlineFragmentNode | undefined;
  readonly schema: GraphQLSchema;
  readonly root: GraphQLObjectType;
}): SelectionSetNode | undefined => {
  const { fragment, schema, root } = options;
  if (!fragment?.typeCondition) return fragment?.selectionSet;
  const type = schema.getType(fragment.typeCondition.name.value);
  if (type && isTypeSubTypeOf(schema, root, type)) return fragment.selectionSet;
  return undefined;
};

function* collectRootFields(options: {
  readonly document: DocumentNode;
  readonly selectionSet: SelectionSetNode;
  readonly schema: GraphQLSchema;
  readonly root: GraphQLObjectType;
}): Iterable<FieldNode> {
  const { document, selectionSet, schema, root } = options;
  const fragments = new Map(
    document.definitions
      .filter((node) => node.kind === Kind.FRAGMENT_DEFINITION)
      .map((node) => [node.name.value, node]),
  );
  const pending = [selectionSet];
  // Count potential writes independently of directive variables.
  for (let current = pending.pop(); current; current = pending.pop()) {
    for (const selection of current.selections) {
      if (selection.kind === Kind.FIELD) {
        yield selection;
        continue;
      }
      const fragment = takeFragment(selection, fragments);
      const nested = rootFragmentSelection({ fragment, schema, root });
      if (nested) pending.push(nested);
    }
  }
}

const selectsMultipleMutationFields = (fields: Iterable<FieldNode>): boolean => {
  const responseNames = new Set<string>();
  for (const field of fields) {
    if (field.name.value === '__typename') continue;
    responseNames.add(field.alias?.value ?? field.name.value);
    if (responseNames.size > 1) return true;
  }
  return false;
};

export const checkMutationLimit = (args: ExecutionArgs): GraphQLError | undefined => {
  const { document, operationName, schema } = args;
  const operation = getOperationAST(document, operationName);
  const root = schema.getMutationType();
  if (operation?.operation !== 'mutation' || !root) return undefined;

  const fields = collectRootFields({
    document,
    selectionSet: operation.selectionSet,
    schema,
    root,
  });
  if (selectsMultipleMutationFields(fields)) {
    return new GraphQLError('A GraphQL request may select at most one root mutation field.', {
      nodes: operation,
      extensions: { code: 'GRAPHQL_MUTATION_LIMIT_EXCEEDED' },
    });
  }
  return undefined;
};
