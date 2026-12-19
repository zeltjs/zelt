import type { AnyGqlScalar } from '../../authoring/scalar/scalar.types';
import type { GraphqlModelBinding, GraphqlModelFields, GraphqlModels } from '../model.types';
export type GeneratedGraphqlBinding = GraphqlModelBinding;

// GeneratedGraphqlRuntime is the runtime manifest consumed by the executor.
// Code-first generation is one producer. Schema-first generation can produce
// the same shape from SDL + resolver bindings.
export type GeneratedGraphqlRuntime = {
  readonly schemaSdl: string;
  readonly bindings: Partial<Record<'Query' | 'Mutation', Record<string, GeneratedGraphqlBinding>>>;
  readonly models?: GraphqlModels;
  readonly modelFields?: GraphqlModelFields;
  readonly enumFields?: Record<string, Record<string, Readonly<Record<string, string>>>>;
  readonly scalars?: Record<string, AnyGqlScalar>;
  readonly typeChecks?: Record<string, GeneratedGraphqlBinding>;
};

export type GraphqlRuntimeManifest = GeneratedGraphqlRuntime;

export type GraphqlPrebuiltEntry = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolversHash: string;
};
