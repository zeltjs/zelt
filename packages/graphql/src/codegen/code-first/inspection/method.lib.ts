import { extractGraphqlArgsRef } from '../arguments/main';
import { readOutput } from '../output/main';
import type { ModelMethod, ResolverInput, RootMethod } from '../resolver.types';
import type { MethodTypeNames } from './method.types';
/** @throws {Error} */
export const getMethodTypeNames = (
  { declaration: node, name: methodName, returnType: tsReturnType }: RootMethod | ModelMethod,
  reader: ResolverInput,
  graph: import('../output/main').OutputGraph,
): MethodTypeNames => {
  const argsSchemaRef = extractGraphqlArgsRef(node, node.getSourceFile(), reader.ts);

  const result = readOutput(tsReturnType, reader, graph);
  if (result.kind === 'rejected') throw new Error(`${methodName}: ${result.reason}`);
  return { argsSchemaRef, returnType: result.value };
};
