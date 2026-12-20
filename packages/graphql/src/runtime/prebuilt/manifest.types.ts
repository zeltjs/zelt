import type { AnyGqlScalar } from '../../authoring/scalar/main';
import type { EnumDeclarations } from '../enum/main';
import type { Invocation } from '../invocation/main';
import type { GraphqlModelFields, GraphqlModels } from '../model.types';
import type { UnionChecks } from '../union/main';
export type GeneratedGraphqlBinding = Invocation;

// GeneratedGraphqlRuntime is the runtime manifest consumed by the executor.
// Both code-first and schema-first lines produce it: code-first generates it
// from resolver TypeScript metadata, while schema-first builds a manifest of
// the same shape from SDL + resolver bindings.
export type GeneratedGraphqlRuntime = {
  objectFields?: 'data';
  readonly schemaSdl: string;
  readonly bindings: Record<string, Record<string, GeneratedGraphqlBinding>>;
  readonly models?: GraphqlModels;
  readonly modelFields?: GraphqlModelFields;
  readonly enums?: EnumDeclarations;
  readonly scalars?: Record<string, AnyGqlScalar>;
  readonly typeChecks?: UnionChecks;
};

export type GraphqlRuntimeManifest = GeneratedGraphqlRuntime;

export type GraphqlPrebuiltEntry = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolversHash: string;
};
