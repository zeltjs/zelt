import type {
  KeyedMethodValue,
  ObjectFromKeyedValues,
  ObjectFromNonEmptyKeyedValues,
} from '@zeltjs/unsafe-type-lib';

export type ServiceResolver = {
  /** Defers startup during initialization; once ready, starts lazily resolved instances before returning. */
  readonly get: <T extends object>(cls: new (...args: never[]) => T) => Promise<T>;
  readonly registerShutdown: RegisterRuntimeShutdown;
  readonly prebuilt?: ZeltPrebuilt | undefined;
};

export type ZeltPrebuilt = {
  version: 1;
  readonly features: Readonly<Record<string, unknown>>;
};

export type RuntimeShutdownCallback = () => void | Promise<void>;
export type RuntimeShutdownOptions = {
  /** Defaults to before. After callbacks run after lifecycle disposal, including failed cleanup. */
  readonly phase: 'before' | 'after';
};
export type RegisteredRuntimeShutdown = () => Promise<void>;
export type RegisterRuntimeShutdown = (
  callback: RuntimeShutdownCallback,
  options?: RuntimeShutdownOptions,
) => RegisteredRuntimeShutdown;

export type RuntimeFeature = {
  readonly realize: (resolver: ServiceResolver) => void | Promise<void>;
};

export type FeatureManagedClass = new (...args: never[]) => object;

type EmptyCapabilities = Record<never, never>;

export abstract class Feature<
  TKey extends string = string,
  TReadyCaps extends object = object,
  TStaticCaps extends object = EmptyCapabilities,
> {
  abstract readonly key: TKey;
  readonly runtimeFeatures?: () => readonly RuntimeFeature[];
  abstract featureClasses(): readonly FeatureManagedClass[];
  abstract blueprint(): TStaticCaps;
  /** Builds runtime operations without executing injected feature operations during initialization. */
  abstract realize(resolver: ServiceResolver): TReadyCaps | Promise<TReadyCaps>;
}

export type ConfiguredFeature<
  TKey extends string = string,
  TReadyCaps extends object = object,
  TStaticCaps extends object = EmptyCapabilities,
> = Feature<TKey, TReadyCaps, TStaticCaps>;

export type FeatureClass<TFeature extends ConfiguredFeature = ConfiguredFeature> = (abstract new (
  ...args: never[]
) => TFeature) & { readonly defaultKey?: string };

export type FeatureReadyCapabilities<TFeature extends ConfiguredFeature> = KeyedMethodValue<
  TFeature,
  'realize'
>;

export type FeatureEntry<TFeature extends ConfiguredFeature> = {
  readonly key: TFeature['key'];
  readonly feature: TFeature;
  readonly capabilities: FeatureReadyCapabilities<TFeature>;
};

export type FeatureCaps<TFeature extends ConfiguredFeature> = {
  readonly [TKey in TFeature['key']]: TFeature extends ConfiguredFeature<
    TFeature['key'],
    infer TReadyCaps,
    object
  >
    ? TReadyCaps
    : never;
};

export type NamespacedCaps<F extends readonly ConfiguredFeature[]> = ObjectFromKeyedValues<
  F,
  'realize'
>;

export type StaticNamespacedCaps<F extends readonly ConfiguredFeature[]> =
  ObjectFromNonEmptyKeyedValues<F, 'blueprint'>;
