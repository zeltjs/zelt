import type { FieldNode, SelectionSetNode, ValidationContext, ValidationRule } from 'graphql';
import { GraphQLError, Kind, OperationTypeNode } from 'graphql';
import { match } from 'ts-pattern';

const fieldResponseKeys = (field: FieldNode): readonly string[] =>
  field.name.value === '__typename' ? [] : [(field.alias ?? field.name).value];

// Fragment cycles are reported by NoFragmentCyclesRule, but rules share one
// visitor pass, so this walk must stop on its own.
const rootResponseKeys = (
  context: ValidationContext,
  selectionSet: SelectionSetNode,
  visited: ReadonlySet<string>,
): readonly string[] =>
  selectionSet.selections.flatMap((selection) =>
    match(selection)
      .with({ kind: Kind.FIELD }, fieldResponseKeys)
      .with({ kind: Kind.INLINE_FRAGMENT }, (inline) =>
        rootResponseKeys(context, inline.selectionSet, visited),
      )
      .with({ kind: Kind.FRAGMENT_SPREAD }, (spread) => {
        const name = spread.name.value;
        const fragment = visited.has(name) ? undefined : context.getFragment(name);
        return fragment
          ? rootResponseKeys(context, fragment.selectionSet, new Set([...visited, name]))
          : [];
      })
      .exhaustive(),
  );

// Root mutation fields run one after another without a shared transaction,
// so a failure in one leaves the side effects of the others committed.
export const singleMutationRule: ValidationRule = (context) => ({
  OperationDefinition(node) {
    if (node.operation !== OperationTypeNode.MUTATION) return;
    const keys = [...new Set(rootResponseKeys(context, node.selectionSet, new Set()))];
    if (keys.length <= 1) return;
    context.reportError(
      new GraphQLError(
        `A mutation operation must select exactly one root field, but selected ${keys.length}: ${keys.join(', ')}.`,
        { nodes: node },
      ),
    );
  },
});
