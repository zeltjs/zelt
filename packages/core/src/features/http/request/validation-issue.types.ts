import type { ValidationIssue } from '../error/error.types';

type JsonPrimitive = string | number | boolean | null;
type JsonRequirement = JsonPrimitive | readonly JsonPrimitive[];

// Valibot issues also carry the received input, which must not be echoed back to clients.
type ValibotIssueDetail<TIssue> = TIssue extends {
  readonly kind: infer TKind;
  readonly type: infer TType;
  readonly expected: infer TExpected;
}
  ? { readonly kind: TKind; readonly type: TType; readonly expected: TExpected } & (TIssue extends {
      readonly requirement: infer TRequirement extends JsonRequirement;
    }
      ? { readonly requirement: TRequirement }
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
