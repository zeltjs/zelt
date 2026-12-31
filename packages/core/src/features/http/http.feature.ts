import type { FeatureManagedClass, FeatureName, ServiceResolver } from '../../app';
import { Feature } from '../../app';
import { HttpRequestConfig } from '../../built-in-service';
import { ContextRuntimeService } from '../../kernel';
import { HttpService } from './http.service';
import type {
  ControllerClass,
  HttpCapabilities,
  HttpFeatureCapabilities,
  HttpModuleOptions,
  HttpMountableCapabilities,
  HttpMountableFeatureModule,
  HttpStaticCapabilities,
} from './http.types';
import { requireController, resolveRoutes } from './routing';

// Delegating declarations must not transfer ownership of the mount to their provider.
const mountedBlueprint = (child: HttpMountableFeatureModule): HttpStaticCapabilities => {
  const node = child.blueprint();
  if (node.module === child) return node;
  return {
    module: child,
    path: node.path,
    getControllers: () => node.getControllers(),
    getMiddlewares: () => node.getMiddlewares(),
    getErrorHandlers: () => node.getErrorHandlers(),
    getChildren: () => node.getChildren(),
  };
};

export const HTTP_FEATURE_KEY = 'http' as const;

/** @throws {ZeltDecoratorUsageError | ZeltReadyFailedError | ZeltLifecycleStateError} */
export class HttpFeature<TName extends string = string>
  extends Feature<TName, HttpFeatureCapabilities, HttpStaticCapabilities>
  implements HttpMountableFeatureModule
{
  static get defaultKey(): typeof HTTP_FEATURE_KEY {
    return HTTP_FEATURE_KEY;
  }
  readonly key: TName;
  readonly path: string;
  private readonly opts: HttpModuleOptions<string>;
  private readonly controllers: readonly ControllerClass[];
  private readonly children: readonly HttpMountableFeatureModule[];

  /** @throws {ZeltDecoratorUsageError} */
  constructor(opts: HttpModuleOptions<TName>, key: TName) {
    super();
    this.opts = opts;
    this.key = key;
    this.path = opts.path ?? '/';
    this.controllers = opts.controllers ?? [];
    this.children = opts.children ?? [];
    for (const controller of this.controllers) requireController(controller);
  }

  readonly featureClasses = (): readonly FeatureManagedClass[] => {
    return [...this.controllers, ...this.children.flatMap((child) => child.featureClasses())];
  };

  readonly blueprint = (): HttpStaticCapabilities => ({
    module: this,
    path: this.path,
    getControllers: () => this.controllers,
    getMiddlewares: () => this.opts.middlewares ?? [],
    getErrorHandlers: () => this.opts.errorHandlers ?? [],
    getChildren: () => this.children.map(mountedBlueprint),
  });

  override readonly runtimeFeatures = () =>
    this.children.flatMap((child) => child.runtimeFeatures?.() ?? []);

  readonly realize = async (resolver: ServiceResolver): Promise<HttpFeatureCapabilities> => {
    const service = await resolver.get(HttpService);
    const requests = await resolver.get(HttpRequestConfig);
    const context = await resolver.get(ContextRuntimeService);
    const routes = resolveRoutes(this.blueprint());

    return this.toCapabilities(await service.createRouter(routes), requests, context);
  };

  /** @throws {TypeError} from the returned HTTP operations */
  private toCapabilities(
    router: HttpMountableCapabilities['router'],
    requests: HttpRequestConfig,
    context: ContextRuntimeService,
  ): HttpFeatureCapabilities {
    /** @throws {TypeError} */
    const fetch = async (request: Request): Promise<Response> => {
      // Request normalization must retain caller storage, including startup scopes.
      const scope = context.createScope();
      const prepared = await requests.prepare(request);
      return scope.run(() => router.fetch(prepared));
    };
    return {
      router,
      fetch,
      request: async (input, init) => fetch(requests.create(input, init)),
    };
  }
}

export function http(
  opts: Omit<HttpModuleOptions, 'name'> & { readonly name?: never },
): HttpFeature<typeof HTTP_FEATURE_KEY>;
export function http<const TName extends string>(
  opts: HttpModuleOptions<TName> & { readonly name: TName & FeatureName<TName> },
): HttpFeature<TName>;
export function http<const TName extends string>(
  opts: HttpModuleOptions<TName>,
): HttpFeature<TName | typeof HTTP_FEATURE_KEY>;
export function http<const TName extends string>(
  opts: HttpModuleOptions<TName>,
): HttpFeature<TName | typeof HTTP_FEATURE_KEY> {
  const key = opts.name ?? HTTP_FEATURE_KEY;
  return new HttpFeature<TName | typeof HTTP_FEATURE_KEY>(opts, key);
}
export type {
  HttpCapabilities,
  HttpMountableCapabilities,
  HttpMountableFeatureModule,
  HttpStaticCapabilities,
};
