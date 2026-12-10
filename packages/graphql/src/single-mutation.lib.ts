import type { SelectionNode, ValidationRule } from 'graphql';
import { GraphQLError, Kind, OperationTypeNode } from 'graphql';

const isTypename = (selection: SelectionNode): boolean =>
  selection.kind === Kind.FIELD && selection.name.value === '__typename';

// Root mutation fields run one after another without a shared transaction,
// so a failure in one leaves the side effects of the others committed.
// Fragments are rejected at the root so the count is read off the document
// as written, without re-implementing field collection.
export const singleMutationRule: ValidationRule = (context) => ({
  OperationDefinition(node) {
    if (node.operation !== OperationTypeNode.MUTATION) return;
    const selections = node.selectionSet.selections.filter((selection) => !isTypename(selection));
    if (selections.length === 1 && selections[0]?.kind === Kind.FIELD) return;
    context.reportError(
      new GraphQLError(
        'A mutation operation must select exactly one root field, written directly without fragments.',
        { nodes: node.selectionSet },
      ),
    );
  },
});
