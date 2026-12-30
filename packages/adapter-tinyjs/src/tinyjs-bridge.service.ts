import { Injectable, inject, RuntimeShutdownService, ZeltLifecycleStateError } from '@zeltjs/core';
import { createFetchBridge } from './fetch-bridge.lib';
import { bridgeUrl } from './shared';
import type { TinyjsNativeApp } from './shared/bridge.types';
import { DEFAULT_TINYJS_ORIGIN, TINYJS_FETCH_METHOD } from './shared/bridge.types';
import type { TinyjsAppAdaptor } from './tinyjs-app.adaptor';
import type { TinyjsBridge, TinyjsBridgeOptions, TinyjsBridgeTargets } from './tinyjs-bridge.types';
import { createBridgeFetchers } from './tinyjs-bridge-targets.lib';

@Injectable()
export class TinyjsBridgeService {
  constructor(private readonly runtimeShutdown = inject(RuntimeShutdownService)) {}

  /** @throws {ZeltLifecycleStateError} */
  private assertActive(operation: string, adaptor: TinyjsAppAdaptor): void {
    if (this.runtimeShutdown.state !== 'ready' || adaptor.isDisposed) {
      throw new ZeltLifecycleStateError({ operation, currentState: 'disposed' });
    }
  }

  /** @throws {ZeltLifecycleStateError | TypeError} */
  create<TNative extends TinyjsNativeApp>(
    adaptor: TinyjsAppAdaptor<TNative>,
    http: TinyjsBridgeTargets,
    options: TinyjsBridgeOptions = {},
  ): TinyjsBridge<TNative> {
    this.assertActive('create tinyjs bridge', adaptor);
    const origin = bridgeUrl('/', options.origin ?? DEFAULT_TINYJS_ORIGIN).origin;
    const fetch = createFetchBridge(createBridgeFetchers(http), origin);
    return {
      api: {
        /** @throws {ZeltLifecycleStateError | TypeError} */
        [TINYJS_FETCH_METHOD]: async (payload) => {
          this.assertActive('call tinyjs bridge', adaptor);
          return fetch(payload);
        },
      },
      /** @throws {ZeltLifecycleStateError} */
      init: (native) => {
        this.assertActive('initialize tinyjs app', adaptor);
        adaptor.attach(native);
        // tinyjs awaits done before exiting; keep runtime cleanup in that lifetime.
        // oxlint-disable-next-line typescript/no-misused-promises
        native.done = native.done.finally(this.runtimeShutdown.shutdown);
      },
    };
  }
}
