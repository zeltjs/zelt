import type { AnyGqlScalar } from '../../authoring/scalar/scalar.types';
import type { Invocation } from '../invocation/main';
import type { GraphqlModelFields, GraphqlModels } from '../model.types';
export type GeneratedGraphqlBinding = Invocation;

// GeneratedGraphqlRuntime is the runtime manifest consumed by the executor.
// Code-first generation is one producer. Schema-first generation can produce
// the same shape from SDL + resolver bindings.
export type GeneratedGraphqlRuntime = {
  objectFields?: 'data';
  readonly schemaSdl: string;
  readonly bindings: Record<string, Record<string, GeneratedGraphqlBinding>>;
  readonly models?: GraphqlModels;
  readonly modelFields?: GraphqlModelFields;
  readonly enumFields?: Record<string, Record<string, Readonly<Record<string, string>>>>;
  readonly scalarRefs?: Record<
    string,
    { readonly modulePath: string; readonly exportName: string }
  >;
  readonly scalars?: Record<string, AnyGqlScalar>;
  readonly unions?: Record<string, Record<string, readonly string[]>>;
};

export type GraphqlRuntimeManifest = GeneratedGraphqlRuntime;

export type GraphqlPrebuiltEntry = {
  readonly runtime: GeneratedGraphqlRuntime;
  readonly resolversHash: string;
};
