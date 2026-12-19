import { declaredName } from '../model/typescript/main';
import type { GraphqlObjectOutput, GraphqlUnionOutput } from './output.types';
import type { ResolvedSite } from './site.lib';

type Specializations = Map<object, Specializations>;

// The graph is per schema. Only objects need forward references, since their fields can point back.
export type OutputGraph = {
  objectCount: number;
  readonly objects: Map<object, GraphqlObjectOutput>;
  readonly unions: Map<object, GraphqlUnionOutput>;
  readonly specializations: Specializations;
};

export const createOutputGraph = (): OutputGraph => ({
  objectCount: 0,
  objects: new Map(),
  unions: new Map(),
  specializations: new Map(),
});

const specialization = (graph: OutputGraph, type: object, parameters: readonly object[]) => {
  if (!parameters.length) return type;
  let current = graph.specializations;
  for (const part of [type, ...parameters]) {
    const next: Specializations = current.get(part) ?? new Map<object, Specializations>();
    current.set(part, next);
    current = next;
  }
  return current;
};

export const definitionOf = (site: ResolvedSite, graph: OutputGraph) => {
  if (site.declaration) return { source: site.declaration, name: site.declaration.name };
  // A union written at the use site can have the same checker type as one of its members.
  if (site.alternatives.length > 1 && !site.type.aliasTypeArguments?.length)
    return { source: site.node ?? site.type, name: undefined };
  const name = declaredName(site.type);
  const source = specialization(graph, site.type, site.parameters);
  return { source, name };
};
