import type { ValidationIssue } from '../error/error.types';

type JsonPrimitive = string | number | boolean | null;
type JsonRequirement = JsonPrimitive | readonly JsonPrimitive[];

// A broad number can be non-finite, in which case the whole requirement is omitted.
type RequirementDetail<T extends JsonRequirement> = number extends (
  T extends readonly unknown[]
    ? T[number]
    : T
)
  ? { readonly requirement?: T }
  : { readonly requirement: T };

type ValibotIssueDetail<TIssue> = TIssue extends {
  readonly kind: infer TKind;
  readonly type: infer TType;
  readonly expected: infer TExpected;
}
  ? { readonly kind: TKind; readonly type: TType; readonly expected: TExpected } & (TIssue extends {
      readonly requirement: infer TRequirement extends JsonRequirement;
    }
      ? RequirementDetail<TRequirement>
      : unknown)
  : never;

type SchemaIssueDetail<TSchema> = TSchema extends {
  readonly '~standard': { vendor: 'valibot' };
  readonly '~types'?: infer TTypes;
}
  ? NonNullable<TTypes> extends { readonly issue: infer TIssue }
    ? ValibotIssueDetail<TIssue>
    : unknown
  : unknown;

export type ValidationIssueOf<TSchema> = ValidationIssue & SchemaIssueDetail<TSchema>;
