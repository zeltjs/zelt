import type { FeatureName, ServiceResolver } from '../../app';
import { Feature } from '../../app';
import { HttpRequestConfig } from '../../built-in-service';
import { ContextRuntimeService } from '../../kernel';
import { HttpService } from './http.service';
import type {
  ControllerClass,
  HttpCapabilities,
  HttpFeatureCapabilities,
  HttpMetadata,
  HttpModuleOptions,
  HttpMountableCapabilities,
  HttpMountableFeatureModule,
  HttpStaticCapabilities,
  LocalRouterOptions,
} from './http.types';
import { controllerMetadata, mountControllerMetadata } from './http-children.lib';
import type { MiddlewareInput } from './middleware/middleware.types';
import type { RouteDefinition } from './routing';
import { appliedMiddlewares, collectController, joinPath } from './routing';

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
  private readonly local: LocalRouterOptions;
  private readonly children: readonly {
    readonly child: HttpMountableFeatureModule;
    readonly metadata: HttpMetadata;
  }[];

  /** @throws {ZeltDecoratorUsageError} */
  constructor(opts: HttpModuleOptions<TName>, key: TName) {
    super();
    this.key = key;
    this.path = opts.path ?? '/';
    this.local = {
      path: this.path,
      controllers: (opts.controllers ?? []).map(collectController),
      middlewares: [...(opts.middlewares ?? [])],
      errorHandlers: [...(opts.errorHandlers ?? [])],
    };
    this.children = (opts.children ?? []).map((child) => ({
      child,
      metadata: child.blueprint().getMetadata(),
    }));
  }

  readonly featureClasses = (): readonly ControllerClass[] => {
    return [
      ...this.local.controllers.map(({ controller }) => controller),
      ...this.children.flatMap(({ child }) => child.featureClasses()),
    ];
  };

  // featureClasses() は controllers(+子feature)のみを返し、feature全体に適用される
  // グローバル middleware(opts.middlewares)は含まない。studio の root 収集がこれらにも
  // 到達できるよう、読み取り専用の別メソッドとして公開する(feature.types.ts のインターフェースは変えない)。
  // featureClasses() と同様、children を再帰する(子 feature のグローバル middleware も
  // 発見できるようにする)。children の要素が globalMiddlewares を持たない実装
  // (HttpMountableFeatureModule の他の実装)の場合は構造的に無視する
  readonly globalMiddlewares = (): readonly MiddlewareInput[] => [
    ...this.local.middlewares,
    ...this.children.flatMap(({ child }) => {
      const record: HttpMountableFeatureModule & {
        readonly globalMiddlewares?: () => readonly MiddlewareInput[];
      } = child;
      return record.globalMiddlewares?.() ?? [];
    }),
  ];

  readonly blueprint = (): HttpStaticCapabilities => {
    const metadata = this.collectMetadata();
    const controllers = metadata.controllers.map(({ controller }) => controller);
    return {
      getControllers: () => controllers,
      getMetadata: () => metadata,
    };
  };

  readonly realize = async (resolver: ServiceResolver): Promise<HttpFeatureCapabilities> => {
    const service = await resolver.get(HttpService);
    const requests = await resolver.get(HttpRequestConfig);
    const context = await resolver.get(ContextRuntimeService);
    const local = await service.createLocalRouter(this.local);

    for (const { child, metadata } of this.children) {
      const childCaps = await child.realize(resolver);
      local.mount(childCaps.router, metadata);
    }

    return this.toCapabilities(local.router, requests, context);
  };

  private collectMetadata(): HttpMetadata {
    const ownControllers = this.local.controllers.map(controllerMetadata);
    const childControllers = this.children.flatMap(({ child, metadata }) => {
      return metadata.controllers.map((info) => mountControllerMetadata(info, child));
    });
    const { middlewares, errorHandlers } = this.local;
    return {
      controllers: [...ownControllers, ...childControllers].map((info) => {
        const mounted = mountControllerMetadata(info, this);
        const mountRoute = <T extends RouteDefinition>(route: T): T => ({
          ...route,
          fullPath: joinPath(this.path, route.fullPath),
          middlewares: [...appliedMiddlewares(route.skipped, middlewares), ...route.middlewares],
          errorHandlers: [...route.errorHandlers, ...errorHandlers],
        });
        return {
          ...mounted,
          basePath: joinPath(this.path, info.basePath),
          routes: info.routes.map(mountRoute),
          ...(info.symbolRoutes ? { symbolRoutes: info.symbolRoutes.map(mountRoute) } : {}),
        };
      }),
    };
  }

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
