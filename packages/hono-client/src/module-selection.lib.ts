import type { ControllerClass, HttpAppLike } from './generator/generator.types';

type ModuleSelectionResult =
  | { ok: true; readonly value: HttpAppLike }
  | { ok: false; readonly error: { kind: 'module_not_mounted'; readonly controller: string } };

// Metadata comes from the whole app so routes keep the prefixes of the modules they are mounted under.
export const selectModuleControllers = (
  app: HttpAppLike,
  moduleControllers: readonly ControllerClass[],
): ModuleSelectionResult => {
  const appControllers = app.getControllers();
  const unmounted = moduleControllers.find((cls) => !appControllers.includes(cls));
  if (unmounted)
    return { ok: false, error: { kind: 'module_not_mounted', controller: unmounted.name } };

  const names = new Set(moduleControllers.map((cls) => cls.name));
  const metadata = app.getMetadata();
  const selected = {
    controllers: metadata.controllers.filter((info) => names.has(info.name)),
  };
  return {
    ok: true,
    value: { getMetadata: () => selected, getControllers: () => moduleControllers },
  };
};
