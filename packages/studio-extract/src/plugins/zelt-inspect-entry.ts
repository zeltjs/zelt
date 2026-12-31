// Zelt の app を読み込む子プロセス。tsx で実行され、createApp() までを評価して
// runtime の記録(blueprint と decorator metadata)を JSON で親へ渡す。
// Response types come from the build-time inspector without starting the application.

import { relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { HttpBlueprint, HttpModuleRef, MiddlewareInput, ResolvedRoute } from '@zeltjs/core';
import consola from 'consola';
import { custom, is, parse } from 'valibot';

import type {
  ZeltAuthorized,
  ZeltClass,
  ZeltClassRef,
  ZeltDependency,
  ZeltInspectDiagnostic,
  ZeltInspection,
  ZeltInspectRequest,
  ZeltMiddlewareUse,
  ZeltPosition,
  ZeltRoute,
} from './zelt-inspect-protocol';
import { ZELT_INSPECT_MARKER, ZeltInspectRequestSchema } from './zelt-inspect-protocol';
import { esmEntryUrlFrom } from './zelt-inspect-resolve.lib';

type AnyClass = new (...args: never[]) => unknown;

type SourceLike = { readonly filePath: string; readonly exportName: string };

/**
 * app が読み込んだ @zeltjs/decorator-metadata/inspect の、この子プロセスが使う範囲。
 * 実体は動的 import(identity を app と揃えるため)だが、形は本物の型で受ける。
 */
type InspectApi = Pick<
  typeof import('@zeltjs/decorator-metadata/inspect'),
  | 'getOrCreateProgram'
  | 'getClassMetadata'
  | 'getClassSource'
  | 'getDecoratorApplicationPosition'
  | 'getDependencySources'
  | 'resolveClassSource'
  | 'packageFromPath'
  | 'normalizePackageName'
>;

type ClassMeta = NonNullable<ReturnType<InspectApi['getClassMetadata']>>;

const INSPECT_MEMBERS: readonly string[] = [
  'getOrCreateProgram',
  'getClassMetadata',
  'getClassSource',
  'getDecoratorApplicationPosition',
  'getDependencySources',
  'resolveClassSource',
  'packageFromPath',
  'normalizePackageName',
];

const hasFunctions = (value: unknown, names: readonly string[]): boolean =>
  typeof value === 'object' &&
  value !== null &&
  names.every((name) => typeof Reflect.get(value, name) === 'function');

// 動的 import した module は unknown。schema で形を確かめてから型を与える
const InspectApiSchema = custom<InspectApi>(
  (value) => hasFunctions(value, INSPECT_MEMBERS),
  'the app resolves a @zeltjs/decorator-metadata without the inspect API',
);

const ClassSchema = custom<AnyClass>(
  (value) => typeof value === 'function',
  'the value is not a class',
);

// core の decorator が props に書いた値。class 本体か `{ middleware, options }` のラップ
const MiddlewareInputSchema = custom<MiddlewareInput>(
  (value) => typeof value === 'function' || (typeof value === 'object' && value !== null),
  'the recorded middleware is neither a class nor a bound middleware',
);

type FeatureLike = {
  readonly featureClasses: () => readonly AnyClass[];
  readonly blueprint?: () => unknown;
};
const httpBlueprint = custom<HttpBlueprint>((value) =>
  hasFunctions(value, ['getChildren', 'getControllers', 'getMiddlewares', 'getErrorHandlers']),
);
const featureModule = custom<{ blueprint: () => unknown }>((value) =>
  hasFunctions(value, ['blueprint']),
);
const httpModule = custom<HttpModuleRef>(
  (value) => is(featureModule, value) && is(httpBlueprint, value.blueprint()),
);
const httpApi = custom<Pick<typeof import('@zeltjs/core'), 'resolveRoutes'>>(
  (value) => hasFunctions(value, ['resolveRoutes']),
  'The app requires a core version with resolveRoutes',
);
type AppLike = {
  readonly features: readonly FeatureLike[];
  readonly configs?: readonly AnyClass[];
};

const AppSchema = custom<AppLike>(
  (value) =>
    typeof value === 'object' && value !== null && Array.isArray(Reflect.get(value, 'features')),
  'the configured export is not a zelt app (missing features array)',
);

type AppModule = { readonly [key: string]: unknown };

const ModuleSchema = custom<AppModule>(
  (value) => typeof value === 'object' && value !== null,
  'the module holding the app could not be loaded',
);

// ─── 収集 ───

type HttpInspector = Pick<typeof import('@zeltjs/core/inspect'), 'createResponseInspector'>;
const HttpInspectorSchema = custom<HttpInspector>((value) =>
  hasFunctions(value, ['createResponseInspector']),
);
type Context = {
  readonly inspectResponses: ReturnType<HttpInspector['createResponseInspector']>;
  readonly inspect: InspectApi;
  readonly root: string;
  readonly applicationRoot: string;
  readonly tsconfig: string;
  readonly diagnostics: ZeltInspectDiagnostic[];
};

type Located = { readonly cls: AnyClass; readonly source: SourceLike; readonly ref: ZeltClassRef };

const note = (ctx: Context, code: string, message: string): void => {
  ctx.diagnostics.push({ code, message });
};

// stack trace 由来の path は Windows だと `\\` 区切りになりうるので posix に揃える
const toPosixPath = (filePath: string): string => filePath.replaceAll('\\', '/');

const refOf = (ctx: Context, source: SourceLike): ZeltClassRef => {
  const owner = ctx.inspect.packageFromPath(source.filePath, {
    applicationRoot: ctx.applicationRoot,
  });
  if (owner !== undefined) {
    return {
      package: ctx.inspect.normalizePackageName(owner.name),
      filePath: '',
      exportName: source.exportName,
    };
  }
  return {
    package: null,
    filePath: toPosixPath(relative(ctx.root, source.filePath)),
    exportName: source.exportName,
  };
};

const locate = async (ctx: Context, cls: AnyClass): Promise<Located | null> => {
  const result = await ctx.inspect.getClassSource(cls, { applicationRoot: ctx.applicationRoot });
  if (result.isErr()) {
    note(ctx, 'zelt-class-source-unresolved', `${cls.name}: ${result.error.message}`);
    return null;
  }
  return { cls, source: result.value, ref: refOf(ctx, result.value) };
};

const positionOf = (
  ctx: Context,
  cls: AnyClass,
  target: { kind: 'class' } | { kind: 'method'; name: string },
  props: object,
): ZeltPosition | null => {
  const found = ctx.inspect.getDecoratorApplicationPosition(cls, target, (p) => p === props);
  if (found === undefined) return null;
  return { filePath: toPosixPath(relative(ctx.root, found.sourceFile)), line: found.line };
};

/** middlewares の要素は class 本体、または `{ middleware, options }` のラップ */
const middlewareClass = (entry: MiddlewareInput): AnyClass =>
  typeof entry === 'function' ? entry : entry.middleware;

const middlewareEntriesOf = (props: object): readonly MiddlewareInput[] => {
  const record: { decorator?: unknown; middlewares?: unknown } = props;
  if (record.decorator !== 'UseMiddleware' || !Array.isArray(record.middlewares)) return [];
  // core の decorator が書いた props なので、要素は MiddlewareInput(middleware.types.ts)
  return record.middlewares.flatMap((entry: unknown) =>
    typeof entry === 'function' || (typeof entry === 'object' && entry !== null)
      ? [parse(MiddlewareInputSchema, entry)]
      : [],
  );
};

const isAuthorized = (props: object): boolean => {
  const record: { decorator?: unknown } = props;
  return record.decorator === 'Authorized';
};

const decoratorNameOf = (props: object): string | null => {
  const record: { decorator?: unknown } = props;
  return typeof record.decorator === 'string' ? record.decorator : null;
};

const usesFromProps = async (
  ctx: Context,
  cls: AnyClass,
  target: { kind: 'class' } | { kind: 'method'; name: string },
  props: readonly object[],
): Promise<ZeltMiddlewareUse[]> => {
  const uses: ZeltMiddlewareUse[] = [];
  for (const prop of props) {
    for (const entry of middlewareEntriesOf(prop)) {
      const located = await locate(ctx, middlewareClass(entry));
      uses.push({
        target: located?.ref ?? null,
        on: target,
        position: positionOf(ctx, cls, target, prop),
      });
    }
  }
  return uses;
};

const middlewaresOf = async (
  ctx: Context,
  cls: AnyClass,
  meta: ClassMeta,
): Promise<ZeltMiddlewareUse[]> => {
  const uses = await usesFromProps(ctx, cls, { kind: 'class' }, meta.props);
  for (const method of meta.methods) {
    if (typeof method.name !== 'string') continue;
    uses.push(
      ...(await usesFromProps(ctx, cls, { kind: 'method', name: method.name }, method.props)),
    );
  }
  return uses;
};

const authorizedOf = (ctx: Context, cls: AnyClass, meta: ClassMeta): ZeltAuthorized[] => {
  const found: ZeltAuthorized[] = [];
  for (const method of meta.methods) {
    if (typeof method.name !== 'string') continue;
    for (const prop of method.props) {
      if (!isAuthorized(prop)) continue;
      found.push({
        methodName: method.name,
        position: positionOf(ctx, cls, { kind: 'method', name: method.name }, prop),
      });
    }
  }
  return found;
};

const baseOf = async (ctx: Context, cls: AnyClass): Promise<Located | null> => {
  const prototype: unknown = Object.getPrototypeOf(cls);
  if (typeof prototype !== 'function' || prototype === Function.prototype) return null;
  return locate(ctx, parse(ClassSchema, prototype));
};

/** @throws {UnsupportedTypeScriptVersionError} */
const dependenciesOf = async (
  ctx: Context,
  located: Located,
): Promise<{ readonly dependencies: ZeltDependency[]; readonly nested: SourceLike[] }> => {
  const result = await ctx.inspect.getDependencySources(located.source, {
    tsconfig: ctx.tsconfig,
    applicationRoot: ctx.applicationRoot,
  });
  if (result.isErr()) {
    note(ctx, 'zelt-dependencies-unresolved', `${located.ref.exportName}: ${result.error.message}`);
    return { dependencies: [], nested: [] };
  }
  const dependencies: ZeltDependency[] = [];
  const nested: SourceLike[] = [];
  for (const dependency of result.value) {
    if (dependency.kind !== 'class') {
      note(
        ctx,
        'zelt-dependency-unresolved',
        `${located.ref.exportName}.${dependency.localName}: ${dependency.reason}`,
      );
      continue;
    }
    const ref = refOf(ctx, dependency.source);
    dependencies.push({ target: ref, localName: dependency.localName, line: dependency.line });
    if (ref.package === null) nested.push(dependency.source);
  }
  return { dependencies, nested };
};

const classOfSource = async (ctx: Context, source: SourceLike): Promise<AnyClass | null> => {
  const result = await ctx.inspect.resolveClassSource(source);
  if (result.isErr()) {
    note(ctx, 'zelt-class-unresolved', `${source.exportName}: ${result.error.message}`);
    return null;
  }
  return result.value;
};

const decoratorsOf = (meta: ClassMeta): string[] =>
  meta.props.flatMap((prop) => {
    const name = decoratorNameOf(prop);
    return name === null ? [] : [name];
  });

/** @throws {UnsupportedTypeScriptVersionError} */
const classEntryOf = async (
  ctx: Context,
  here: Located,
): Promise<{ readonly entry: ZeltClass; readonly nested: readonly SourceLike[] }> => {
  const meta: ClassMeta = ctx.inspect.getClassMetadata(here.cls) ?? {
    props: [],
    methods: [],
    properties: [],
  };
  const base = await baseOf(ctx, here.cls);
  // package の class は地図では境界の箱なので、中の配線はたどらない(4.2)
  const inner =
    here.ref.package === null ? await dependenciesOf(ctx, here) : { dependencies: [], nested: [] };
  return {
    entry: {
      ref: here.ref,
      decorators: decoratorsOf(meta),
      base: base?.ref ?? null,
      dependencies: inner.dependencies,
      middlewares: await middlewaresOf(ctx, here.cls, meta),
      authorized: authorizedOf(ctx, here.cls, meta),
    },
    nested: inner.nested,
  };
};

/**
 * 登録された class から inject の依存をたどり、地図に載りうる class を集める
 * @throws {UnsupportedTypeScriptVersionError}
 */
const collectClasses = async (
  ctx: Context,
  roots: readonly AnyClass[],
): Promise<{ readonly classes: ZeltClass[]; readonly located: Map<AnyClass, Located> }> => {
  const classes: ZeltClass[] = [];
  const located = new Map<AnyClass, Located>();
  const queue = [...roots];
  const seen = new Set<AnyClass>();
  while (queue.length > 0) {
    const cls = queue.shift();
    if (cls === undefined || seen.has(cls)) continue;
    seen.add(cls);
    const here = await locate(ctx, cls);
    if (here === null) continue;
    located.set(cls, here);
    const { entry, nested } = await classEntryOf(ctx, here);
    classes.push(entry);
    for (const source of nested) {
      const found = await classOfSource(ctx, source);
      if (found !== null) queue.push(found);
    }
  }
  return { classes, located };
};

const declaredClasses = (node: HttpBlueprint): AnyClass[] => [
  ...node.getMiddlewares().map(middlewareClass),
  ...node.getErrorHandlers(),
  ...node.getChildren().flatMap((child) => declaredClasses(child.blueprint())),
];

const inspectRoute = async (
  ctx: Context,
  route: ResolvedRoute,
  located: ReadonlyMap<AnyClass, Located>,
): Promise<ZeltRoute[]> => {
  const ref = located.get(route.controller)?.ref;
  if (!ref || typeof route.methodName !== 'string') {
    note(ctx, 'zelt-controller-unresolved', `${route.controller.name}.${String(route.methodName)}`);
    return [];
  }
  const refs = (cls: AnyClass) => {
    const found = located.get(cls)?.ref;
    return found ? [found] : [];
  };
  const meta = ctx.inspect.getClassMetadata(route.controller);
  if (!meta) return [];
  const result = await ctx.inspectResponses(route);
  if (!result.ok)
    note(ctx, 'zelt-response-unresolved', `${route.method} ${route.fullPath}: ${result.message}`);
  const enabled = (props: readonly object[], inputs: readonly MiddlewareInput[]) =>
    props.flatMap(middlewareEntriesOf).flatMap((input, i) => (inputs.includes(input) ? [i] : []));
  return [
    {
      controller: ref,
      methodName: route.methodName,
      method: route.method,
      fullPath: route.fullPath,
      scopes: route.scopes.map((scope) => ({
        path: scope.path,
        middlewares: scope.middlewares.map(
          (input) => located.get(middlewareClass(input))?.ref ?? null,
        ),
        errorHandlers: scope.errorHandlers.flatMap(refs),
      })),
      responseSources: (result.ok ? result.value : []).map(({ source, responses }) => ({
        source,
        responses: responses.map(
          (reply) => reply && { status: reply.status, format: reply.format },
        ),
      })),
      controllerUses: enabled(meta.props, route.controllerMiddlewares),
      methodUses: enabled(
        meta.methods.filter((m) => m.name === route.methodName).flatMap((m) => m.props),
        route.methodMiddlewares,
      ),
    },
  ];
};
// ─── 入口 ───

/** @throws {Error} from zelt-inspect-resolve.lib.ts:esmEntryUrlFrom */
const importFromApp = async (from: string, name: string, subpath: string): Promise<unknown> =>
  import(esmEntryUrlFrom(from, name, subpath));

/**
 * config が指した export の値をそのまま app として受け取る。app は createApp() の戻り値
 * (機能の設計図)であり、実体は createRuntime() のときに作られる。地図は設計図だけを読むので、
 * module を評価して export を取り出せばよく、app を作る関数を要求する理由はない
 *
 * @throws {ValiError} when the export is missing or is not a zelt app
 */
const loadApp = async (file: string, exportName: string): Promise<AppLike> => {
  const module = parse(ModuleSchema, await import(pathToFileURL(file).href));
  return parse(AppSchema, module[exportName]);
};

const uniqueRefs = (refs: readonly ZeltClassRef[]): ZeltClassRef[] => {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = `${ref.package ?? ''}\u0000${ref.filePath}\u0000${ref.exportName}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * @throws {Error} when the app or the inspect API cannot be loaded
 */
const inspectApplication = async (request: ZeltInspectRequest): Promise<ZeltInspection> => {
  const appFile = resolve(request.root, request.app.filePath);
  const inspect = parse(
    InspectApiSchema,
    await importFromApp(appFile, '@zeltjs/decorator-metadata', './inspect'),
  );
  const app = await loadApp(appFile, request.app.exportName);

  const httpInspector = parse(
    HttpInspectorSchema,
    await importFromApp(appFile, '@zeltjs/core', './inspect'),
  );
  const program = await inspect.getOrCreateProgram(request.tsconfig);
  if (program.isErr()) throw new Error(program.error.message);
  const ctx: Context = {
    inspectResponses: httpInspector.createResponseInspector(program.value),
    inspect,
    root: request.root,
    // The analysis root can contain multiple packages; the app entry identifies its own package.
    applicationRoot:
      inspect.packageFromPath(appFile, { applicationRoot: request.root })?.root ?? request.root,
    tsconfig: request.tsconfig,
    diagnostics: [],
  };
  const featureClasses = app.features.flatMap((feature) => feature.featureClasses());
  const roots: HttpModuleRef[] = app.features.filter((feature) => is(httpModule, feature));
  const { resolveRoutes } = parse(httpApi, await importFromApp(appFile, '@zeltjs/core', '.'));
  const routes = roots.flatMap(resolveRoutes);
  const registeredClasses = [
    ...featureClasses,
    ...roots.flatMap((root) => declaredClasses(root.blueprint())),
    ...(app.configs ?? []),
  ];
  const { classes, located } = await collectClasses(ctx, registeredClasses);
  const refOfClass = (cls: AnyClass): ZeltClassRef[] => {
    const found = located.get(cls);
    return found === undefined ? [] : [found.ref];
  };
  return {
    applicationId: request.applicationId,
    app: request.app,
    registered: uniqueRefs(registeredClasses.flatMap(refOfClass)),

    classes,
    routes: (await Promise.all(routes.map((route) => inspectRoute(ctx, route, located)))).flat(),
    diagnostics: ctx.diagnostics,
  };
};

/** @throws {Error} from zelt-inspect-entry.ts:inspectApplication */
const main = async (): Promise<void> => {
  const argument: unknown = JSON.parse(process.argv[2] ?? '{}');
  const request: ZeltInspectRequest = parse(ZeltInspectRequestSchema, argument);
  const inspection = await inspectApplication(request);
  process.stdout.write(`${ZELT_INSPECT_MARKER}${JSON.stringify(inspection)}\n`);
};

main().catch((error: unknown) => {
  consola.error(error);
  process.exitCode = 1;
});
