import type { ContextMode } from '@zeltjs/core';

// Tests run the app with the context it declares, as production adapters do.
// Loaded lazily so sync apps can be tested where node:async_hooks is unavailable.
export const provideContextMode = async (mode: ContextMode): Promise<void> => {
  if (mode === 'sync') return;
  const { enableAsyncContext } = await import('@zeltjs/core/async-context');
  enableAsyncContext();
};
