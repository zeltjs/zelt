import type { HttpMetadata, HttpMountableFeatureModule } from '@zeltjs/core';

type ModuleSelectionResult =
  | { ok: true; readonly value: HttpMetadata }
  | { ok: false; readonly error: { kind: 'module_not_mounted' } };

// Metadata comes from the app, not the module, so routes keep the prefixes of the modules they are mounted under.
export const selectModuleControllers = (
  metadata: HttpMetadata,
  module: Pick<HttpMountableFeatureModule, 'blueprint'>,
): ModuleSelectionResult => {
  const controllers = metadata.controllers.filter((info) =>
    info.modules.some((mounted) => mounted === module),
  );
  if (controllers.length === 0) return { ok: false, error: { kind: 'module_not_mounted' } };
  return { ok: true, value: { controllers } };
};
