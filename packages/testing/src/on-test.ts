import type {
  ConfigClass,
  ConfiguredFeature,
  FeatureApp,
  RuntimeApp,
  ZeltPrebuilt,
} from '@zeltjs/core';
import { getTestDefaults } from './global-config.lib';
import { registerShutdown } from './shutdown-registry.lib';
import { provideContextMode } from './test-context-mode.lib';

type AnyConfigClass = ConfigClass<object>;

type OnTestOptions = {
  readonly configs?: readonly AnyConfigClass[];
  readonly prebuilt?: ZeltPrebuilt;
};

export const onTest = async <const F extends readonly ConfiguredFeature[]>(
  app: FeatureApp<F>,
  options: OnTestOptions = {},
): Promise<RuntimeApp<F>> => {
  const defaults = getTestDefaults();
  const allConfigs = [...defaults.configs, ...(options.configs ?? [])];

  await provideContextMode(app.contextMode);
  const readyApp = await app.createRuntime({
    configs: allConfigs,
    ...(options.prebuilt === undefined ? {} : { prebuilt: options.prebuilt }),
  });
  registerShutdown(readyApp.shutdown.bind(readyApp));

  return readyApp;
};
