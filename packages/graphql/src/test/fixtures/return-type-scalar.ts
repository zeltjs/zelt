import type { GqlOutput, GqlScalar } from '../../index';
import { gqlScalar } from '../../index';

export type CentsValue = {
  readonly cents: number;
};

export const CentsScalar = gqlScalar('Cents', {
  serialize: (value: CentsValue) => value.cents,
});

export const OtherCentsScalar = gqlScalar('Cents', {
  serialize: (value: CentsValue) => value.cents,
});

export const SkuScalar = gqlScalar('Sku', {
  serialize: (value: string) => `sku:${value}`,
});

export const FlagScalar = gqlScalar('Flag', {
  serialize: (value: boolean) => (value ? 'on' : 'off'),
});

export const NoteScalar = gqlScalar('Note', {
  serialize: (value: string | null) => value ?? 'none',
});

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

export const JsonScalar = gqlScalar('Json', {
  serialize: (value: JsonValue) => value,
});

const makeDoubled = () => gqlScalar('Doubled', { serialize: (value: number) => value * 2 });

// Made by a helper function.
export const DoubledScalar = makeDoubled();

const sharedCodec = { serialize: (value: string) => `shared:${value}` };

// The codec is passed in a variable.
export const SharedCodecScalar = gqlScalar('SharedCodec', sharedCodec);

const _HiddenScalar = gqlScalar('Hidden', {
  serialize: (value: string) => value,
});

// The scalar itself is not exported, so no endpoint outside this module can register it.
export type Hidden = GqlOutput<typeof _HiddenScalar>;

// The declaration style before the scalar name was read from the type. It no longer compiles.
// @ts-expect-error the name must be inferred as a literal type
export const LegacyScalar = gqlScalar<string>('Legacy', {
  serialize: (value: string) => value,
});

// The annotation widens the name, so the type no longer says which scalar this is.
export const WidenedScalar: GqlScalar<string, string> = gqlScalar('Widened', {
  serialize: (value: string) => value,
});

export const MoneyObjScalar = gqlScalar('MoneyObj', {
  serialize: (value: { readonly cents: number }) => value.cents,
});

export const ShadowedScalar = gqlScalar('Shadowed', {
  serialize: (value: string) => `sku:${value}`,
});

export const MixedScalar = gqlScalar('Mixed', {
  serialize: (value: string | { readonly cents: number }) =>
    typeof value === 'string' ? value : value.cents,
});

// @ts-expect-error an empty name names no scalar
export const EmptyNameScalar = gqlScalar('', {
  serialize: (value: string) => value,
});
