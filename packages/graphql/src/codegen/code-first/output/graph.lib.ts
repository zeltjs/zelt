import { declaredName } from '../model/typescript/main';
import type { GraphqlObjectOutput, GraphqlUnionOutput } from './output.types';
import type { Argument, ResolvedSite } from './site.lib';

type Specializations = Map<object | undefined, Specializations>;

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

const branch = (parent: Specializations, part: object | undefined): Specializations => {
  const existing = parent.get(part);
  if (existing) return existing;
  const child: Specializations = new Map();
  parent.set(part, child);
  return child;
};

const specialize = (root: Specializations, parameters: readonly Argument[]): Specializations => {
  let current = root;
  for (const slot of parameters) {
    if (slot.kind === 'implicit') current = branch(current, undefined);
    if (slot.kind === 'declared') current = branch(current, slot.symbol);
    if (slot.kind === 'nested') current = branch(current, specialize(root, slot.children));
  }
  return current;
};

const specialization = (graph: OutputGraph, type: object, parameters: readonly Argument[]) => {
  if (parameters.every((slot) => slot.kind === 'implicit')) return type;
  return specialize(branch(graph.specializations, type), parameters);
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
