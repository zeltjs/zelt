import { extractGraphqlArgsRef } from '../arguments/main';
import type { ModelMethod, ModelResolverInput } from '../model/resolver.types';

import { readOutput, resultSite } from '../output/main';
import type { MethodTypeNames } from './method.types';
/** @throws {Error} */
export const getMethodTypeNames = (
  { declaration: node, name: methodName, returnType: tsReturnType }: ModelMethod,
  reader: ModelResolverInput,
  model: boolean,
  graph: import('../output/main').OutputGraph,
): MethodTypeNames => {
  const argsSchemaRef = extractGraphqlArgsRef(node, node.getSourceFile(), reader.ts);
  if (model) return { argsSchemaRef, returnType: undefined };
  const result = readOutput(
    resultSite({ type: tsReturnType, node: node.type }, reader),
    reader,
    graph,
  );
  if (result.kind === 'rejected') throw new Error(`${methodName}: ${result.reason}`);
  return { argsSchemaRef, returnType: result.value };
};
