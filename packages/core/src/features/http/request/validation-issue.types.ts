import type { ValidationIssue } from '../error/error.types';

type JsonPrimitive = string | number | boolean | null;
type JsonRequirement = JsonPrimitive | readonly JsonPrimitive[];

// TypeScript preserves overflowing literals as distinct positive and negative infinity types.
type NonFinite = 1e999 | -1e999;
type RequirementValue<T> = T extends readonly unknown[] ? T[number] : T;

type RequirementDetail<T, Json = Extract<T, JsonRequirement>> = [Json] extends [never]
  ? unknown
  : [Exclude<T, Json> | Extract<NonFinite, RequirementValue<Json>>] extends [never]
    ? { readonly requirement: Json }
    : { readonly requirement?: Json };

type ValibotIssueDetail<TIssue> = TIssue extends {
  readonly kind: infer TKind;
  readonly type: infer TType;
  readonly expected: infer TExpected;
}
  ? { readonly kind: TKind; readonly type: TType; readonly expected: TExpected } & (TIssue extends {
      readonly requirement: infer TRequirement;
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
