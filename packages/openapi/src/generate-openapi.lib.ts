import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { HttpModuleRef, ResolvedRoute } from '@zeltjs/core';
import { resolveRoutes, ZeltDecoratorUsageError, ZeltPluginConfigurationError } from '@zeltjs/core';
import type {
  ResponseSource,
  TypedResponseInfo,
  UnknownResponseSummary,
} from '@zeltjs/core/inspect';
import { createResponseInspector, summarizeUnknownResponses } from '@zeltjs/core/inspect';
import type {
  ClassMetadata,
  InspectOptions,
  MethodInfo,
  ParamInfo,
} from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import type { RequestSchemaRef, ValidationTarget } from './analyze-handler.lib';
import { analyzeParamFromPosition } from './analyze-handler.lib';
import type { SchemaResolver } from './resolve-schema.lib';
import { resolveValidatedSchema } from './resolve-schema.lib';
import type { JsonSchema, SchemaAdapter } from './schema.types';
import { typeInfoToJsonSchema } from './type-to-schema.lib';

type TSProgram = import('typescript').Program;
type TypeScriptModule = typeof import('typescript');

export type RouteInfo = {
  readonly method: string;
  readonly path: string;
  readonly fullPath: string;
  readonly methodName: string;
  readonly resolved?: ResolvedRoute;
};

export type ControllerClass = new (...args: never[]) => object;

export type ControllerRouteInfo = {
  readonly basePath: string;
  readonly name: string;
  readonly routes: readonly RouteInfo[];
};

type ControllerRouteInfoWithSource = ControllerRouteInfo & { readonly sourceFile: string };

export type GenerateOpenApiOptions = {
  readonly distDir: string;
  readonly loadModule?: (filePath: string) => Promise<unknown>;
  readonly strict?: boolean;
  readonly onWarn?: (message: string) => void;
  readonly module?: HttpModuleRef;
  readonly tsconfig?: string;
  readonly title?: string;
  readonly version?: string;
  readonly schemaAdapter?: SchemaAdapter;
  readonly schemaResolver?: SchemaResolver;
};

export type GenerateOpenApiResult = {
  readonly changed: boolean;
  readonly warnings: readonly string[];
};

type SchemaMap = Record<string, JsonSchema>;
type Operation = Record<string, unknown>;
type PathItem = Record<string, Operation>;

type OpenApiDoc = {
  openapi: '3.1.0';
  readonly info: { readonly title: string; readonly version: string };
  readonly paths: Readonly<Record<string, PathItem>>;
  readonly components: { readonly schemas: Readonly<SchemaMap> };
};

const toOpenApiPath = (p: string): string => p.replace(/:(\w+)/g, '{$1}');

const extractPathParams = (path: string): string[] => {
  const matches = path.match(/:(\w+)/g);
  return matches ? matches.map((m) => m.slice(1)) : [];
};

const buildPathParams = (
  pathParams: readonly string[],
): readonly Record<string, unknown>[] | undefined => {
  if (pathParams.length === 0) return undefined;
  return pathParams.map((name) => ({
    in: 'path',
    name,
    required: true,
    schema: { type: 'string' },
  }));
};

const findMethodInfo = (metadata: ClassMetadata, methodName: string): MethodInfo | undefined =>
  metadata.methods.find((m) => m.name === methodName);

const isNoBodyMethod = (method: string): boolean => method === 'GET' || method === 'DELETE';

const targetToContentType = (target: ValidationTarget): string =>
  target === 'form' ? 'multipart/form-data' : 'application/json';

const resolveRequestSchemaRef = (
  methodInfo: MethodInfo | undefined,
  program: TSProgram,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  if (!methodInfo) return { kind: 'none' };
  for (const param of methodInfo.params) {
    const ref = analyzeParamFromMaybePos(param, program, ts);
    if (ref.kind !== 'none') return ref;
  }
  return { kind: 'none' };
};

const analyzeParamFromMaybePos = (
  param: ParamInfo,
  program: TSProgram,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  if (!param.pos) return { kind: 'none' };
  return analyzeParamFromPosition(program, ts, param.pos);
};

/** @throws {Error} */
const buildRequestBody = async (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  ref: RequestSchemaRef,
  schemas: SchemaMap,
  schemaAdapter: SchemaAdapter | undefined,
  schemaResolver: SchemaResolver | undefined,
): Promise<Operation | undefined> => {
  if (isNoBodyMethod(route.method)) return undefined;
  if (ref.kind === 'none') return undefined;
  if (ref.kind === 'unresolved') {
    const hint =
      ref.reason === 'target'
        ? "use a single literal target ('json' or 'form')"
        : 'pass a named, exported schema directly to request()';
    throw new Error(
      `Controller ${controller.name}.${route.methodName}: cannot resolve request ${ref.reason}, ${hint}`,
    );
  }
  if (!schemaAdapter) {
    throw new Error(
      `Controller ${controller.name}.${route.methodName} uses request() but no schemaAdapter was provided to generateOpenApi`,
    );
  }

  const schema = await resolveValidatedSchema(
    ref.modulePath,
    ref.exportName,
    schemaAdapter,
    schemaResolver,
  );

  const refName = `${controller.name}_${route.methodName}_Request`;
  schemas[refName] = schema;
  return {
    required: true,
    content: {
      [targetToContentType(ref.target)]: { schema: { $ref: `#/components/schemas/${refName}` } },
    },
  };
};

const responseContentType = (format: TypedResponseInfo['format']): string | undefined =>
  match(format)
    .with('json', () => 'application/json')
    .with('text', 'streamText', () => 'text/plain')
    .with('sse', () => 'text/event-stream')
    .with('body', 'stream', () => 'application/octet-stream')
    .with('empty', 'redirect', () => undefined)
    .exhaustive();

type SchemaRef = { readonly $ref: string };
type MediaSchema = {
  schema:
    | (SchemaRef & { oneOf?: never; anyOf?: never })
    | { oneOf: readonly SchemaRef[]; anyOf?: never }
    | { anyOf: readonly SchemaRef[]; oneOf?: never };
};
type ResponseEntry = { description: string; content?: Record<string, MediaSchema> };
const prefix = '#/components/schemas/';

const alternatives = ({ schema }: MediaSchema) => {
  return schema.oneOf ?? schema.anyOf ?? [schema];
};

const requiredCode = (schema: JsonSchema | undefined) =>
  schema?.type === 'object' && schema.required?.includes('code')
    ? schema.properties?.['code']?.['const']
    : undefined;

const mergeSchemas = (refs: readonly SchemaRef[], schemas: SchemaMap) => {
  const codes = new Set<string>();
  for (const ref of refs) {
    const schema = schemas[ref.$ref.slice(prefix.length)];
    const code = requiredCode(schema);
    if (typeof code !== 'string' || codes.has(code)) return { anyOf: refs };
    codes.add(code);
  }
  return { oneOf: refs };
};

const addSchema = (entry: ResponseEntry, media: string, key: string, schemas: SchemaMap) => {
  entry.content ??= {};
  const existing = entry.content[media];
  const ref = { $ref: `${prefix}${key}` };
  if (!existing) {
    entry.content[media] = { schema: ref };
    return;
  }
  const refs = alternatives(existing);
  if (!refs.some((item) => item.$ref === ref.$ref))
    entry.content[media] = { schema: mergeSchemas([...refs, ref], schemas) };
};

const registerSchema = (schemas: SchemaMap, base: string, schema: JsonSchema) => {
  let key = base;
  for (let i = 2; schemas[key] && JSON.stringify(schemas[key]) !== JSON.stringify(schema); i++)
    key = `${base}_${i}`;
  schemas[key] = schema;
  return key;
};

const responseBodySchema = (reply: TypedResponseInfo): JsonSchema =>
  match(reply.format)
    .with('json', 'text', () => typeInfoToJsonSchema(reply.body).schema)
    .with('streamText', 'sse', () => ({ type: 'string' }))
    .with('body', 'stream', () => ({ type: 'string', format: 'binary' }))
    .with('empty', 'redirect', () => ({}))
    .exhaustive();

const formatOpenApiWarnings = (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  summary: UnknownResponseSummary,
): string[] => {
  const prefix = `[openapi] WARN: ${route.method} ${route.fullPath} (${controller.name}.${route.methodName})`;
  const warnings: string[] = [];
  if (summary.opaqueSources.length) {
    const sources = summary.opaqueSources.join(', ');
    warnings.push(
      summary.knownStatuses.length
        ? `${prefix}: Unknown response from ${sources}. OpenAPI "default" does not cover documented statuses (${summary.knownStatuses.join(', ')}); use strict: true with a terminal ErrorHandler for a closed contract.`
        : `${prefix}: Unknown response from ${sources}; use strict: true to fail on unknown responses.`,
    );
  }
  if (summary.unknownBodies.length) {
    const details = summary.unknownBodies
      .map((item) => `${item.status} from ${item.source}`)
      .join(', ');
    warnings.push(
      `${prefix}: Unknown response body (${details}); use strict: true to fail on unknown responses.`,
    );
  }
  return warnings;
};

const addReplyEntry = (
  responses: Record<string, ResponseEntry>,
  schemas: SchemaMap,
  reply: TypedResponseInfo,
  base: string,
): void => {
  const status = String(reply.status);
  responses[status] ??= { description: reply.status >= 400 ? 'Error' : 'OK' };
  const media = responseContentType(reply.format);
  if (!media) return;
  const schema = responseBodySchema(reply);
  if (reply.body.kind === 'unknown' || Object.keys(schema).length)
    addSchema(responses[status], media, registerSchema(schemas, base, schema), schemas);
};

const addSourceResponses = (
  responses: Record<string, ResponseEntry>,
  schemas: SchemaMap,
  controller: ControllerRouteInfo,
  route: RouteInfo,
  { source, responses: types }: ResponseSource,
): void => {
  for (const [index, reply] of types.entries()) {
    if (!reply) continue;
    const suffix = types.length > 1 ? `_${reply.status}_${index}` : '';
    const base =
      source === 'controller'
        ? `${controller.name}_${route.methodName}_Response${suffix}`
        : `${source.replace(':', '_')}_${reply.status}`;
    addReplyEntry(responses, schemas, reply, base);
  }
};

/** @throws {Error} */
export const responseSchemas = (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  sources: readonly ResponseSource[],
  schemas: SchemaMap,
  strict: boolean,
  onWarn?: (message: string) => void,
) => {
  const summary = summarizeUnknownResponses(sources);
  if (strict && summary.allSources.length)
    throw new Error(
      `${route.method} ${route.fullPath} (${controller.name}.${route.methodName}): Unknown response from ${summary.allSources.join(', ')}`,
    );
  const responses: Record<string, ResponseEntry> = {};
  for (const entry of sources) addSourceResponses(responses, schemas, controller, route, entry);
  if (summary.opaqueSources.length) {
    responses['default'] = {
      description: `Unknown response from ${summary.opaqueSources.join(', ')}`,
    };
  }
  if (onWarn) {
    for (const warning of formatOpenApiWarnings(controller, route, summary)) onWarn(warning);
  }
  return responses;
};

type SchemaContext = {
  readonly inspect: ReturnType<typeof createResponseInspector>;
  readonly strict: boolean;
  readonly onWarn: (message: string) => void;
  readonly program: TSProgram;
  readonly ts: TypeScriptModule;
  readonly schemaAdapter: SchemaAdapter | undefined;
  readonly schemaResolver: SchemaResolver | undefined;
};

/** @throws {Error} */
const buildOperation = async (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  methodInfo: MethodInfo | undefined,
  ctx: SchemaContext,
  schemas: SchemaMap,
): Promise<Operation> => {
  const op: Operation = {};

  const pathParams = extractPathParams(route.fullPath);
  const params = buildPathParams(pathParams);
  if (params) op['parameters'] = params;

  const ref = resolveRequestSchemaRef(methodInfo, ctx.program, ctx.ts);
  const reqBody = await buildRequestBody(
    controller,
    route,
    ref,
    schemas,
    ctx.schemaAdapter,
    ctx.schemaResolver,
  );
  if (reqBody) op['requestBody'] = reqBody;

  if (!route.resolved) throw new Error(`Missing route for ${route.method} ${route.fullPath}`);
  const result = await ctx.inspect(route.resolved);
  if (!result.ok) throw new Error(`${route.method} ${route.fullPath}: ${result.message}`);
  op['responses'] = responseSchemas(
    controller,
    route,
    result.value,
    schemas,
    ctx.strict,
    ctx.onWarn,
  );

  return op;
};

/** @throws {Error} */
const buildControllerRoutes = async (
  controller: ControllerRouteInfoWithSource,
  typeMetadata: ClassMetadata,
  ctx: SchemaContext,
  schemas: SchemaMap,
  paths: Record<string, PathItem>,
): Promise<void> => {
  for (const route of controller.routes) {
    const oaPath = toOpenApiPath(route.fullPath);
    const methodInfo = findMethodInfo(typeMetadata, route.methodName);
    const op = await buildOperation(controller, route, methodInfo, ctx, schemas);

    const existing = paths[oaPath] ?? {};
    existing[route.method.toLowerCase()] = op;
    paths[oaPath] = existing;
  }
};

type ControllerWithMeta = {
  readonly info: ControllerRouteInfoWithSource;
  readonly typeMetadata: ClassMetadata;
};

/** @throws {ZeltPluginConfigurationError | ZeltRouteConfigurationError | ZeltDecoratorUsageError} */
const groupRoutes = (app: HttpModuleRef, module?: HttpModuleRef) => {
  const byClass = new Map<ControllerClass, { basePath: string; routes: RouteInfo[] }>();
  for (const resolved of resolveRoutes(app)) {
    if (module && !resolved.scopes.some((scope) => scope.module === module)) continue;
    const { controller, basePath, method, path, fullPath, methodName } = resolved;
    if (typeof methodName !== 'string')
      throw new ZeltPluginConfigurationError({
        pluginName: 'openapi',
        reason: 'invalid_app',
        details: `${method} ${fullPath} uses ${controller.name}[${String(methodName)}]. Use a string method name for OpenAPI generation.`,
      });
    const routes = byClass.get(controller)?.routes ?? [];
    routes.push({ method, path, fullPath, methodName, resolved });
    byClass.set(controller, { basePath, routes });
  }
  return byClass;
};
/** @throws {ZeltPluginConfigurationError | ZeltRouteConfigurationError | ZeltDecoratorUsageError} */
const selectedRoutes = (app: HttpModuleRef, options: GenerateOpenApiOptions) => {
  const byClass = groupRoutes(app, options.module);
  if (options.module && !byClass.size)
    throw new ZeltPluginConfigurationError({
      pluginName: 'openapi',
      reason: 'invalid_app',
      details: 'module has no routes mounted in app.http',
    });
  return byClass;
};
const buildInspectOptions = (options: GenerateOpenApiOptions): InspectOptions =>
  options.tsconfig
    ? { tsconfig: options.tsconfig, expandStrategy: 'all-named' }
    : { expandStrategy: 'all-named' };

/** @throws {ZeltPluginConfigurationError | ZeltRouteConfigurationError | ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError} */
const resolveControllersWithMetadata = async (
  app: HttpModuleRef,
  options: GenerateOpenApiOptions,
): Promise<readonly ControllerWithMeta[]> => {
  const results: ControllerWithMeta[] = [];
  const inspectOptions = buildInspectOptions(options);

  const byClass = selectedRoutes(app, options);
  const schemaNames = new Set<string>();
  for (const [cls, { basePath, routes }] of byClass) {
    let name = cls.name;
    for (let suffix = 2; schemaNames.has(name); suffix++) name = `${cls.name}_${suffix}`;
    schemaNames.add(name);
    const info = { name, routes, basePath };
    const typeMetadataResult = await getTypeMetadata(cls, inspectOptions);
    if (typeMetadataResult.isErr()) {
      const err = typeMetadataResult.error;
      throw new ZeltDecoratorUsageError({
        decoratorName: 'Controller',
        reason: 'missing_decorator',
        targetName: `${info.name}: failed to get type metadata (${err.code}: ${err.message})`,
      });
    }
    const sourceFile = typeMetadataResult.value.pos?.sourceFile;
    if (!sourceFile) {
      throw new ZeltDecoratorUsageError({
        decoratorName: 'Controller',
        reason: 'missing_decorator',
        targetName: `${info.name}: missing class declaration position`,
      });
    }

    results.push({
      info: { ...info, sourceFile },
      typeMetadata: typeMetadataResult.value,
    });
  }

  return results;
};

const createWarningCollector = (onWarn?: (message: string) => void) => {
  const warnings: string[] = [];
  const collect = (message: string): void => {
    warnings.push(message);
    onWarn?.(message);
  };
  return { warnings, collect };
};

/** @throws {ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError | Error} */
const buildOpenApiDoc = async (
  app: HttpModuleRef,
  options: GenerateOpenApiOptions,
): Promise<{ readonly doc: OpenApiDoc; readonly warnings: readonly string[] }> => {
  const schemas: SchemaMap = {};
  const paths: Record<string, PathItem> = {};
  const { warnings, collect } = createWarningCollector(options.onWarn);

  const tsconfigPath = resolve(options.tsconfig ?? 'tsconfig.json');
  const programResult = await getOrCreateProgram(tsconfigPath);
  if (programResult.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${programResult.error.message}`);
  }
  const { program, ts } = programResult.value;
  const ctx: SchemaContext = {
    inspect: createResponseInspector(programResult.value, options),
    strict: options.strict ?? false,
    onWarn: collect,
    program,
    ts,
    schemaAdapter: options.schemaAdapter,
    schemaResolver: options.schemaResolver,
  };

  const controllersWithMeta = await resolveControllersWithMetadata(app, options);
  for (const { info, typeMetadata } of controllersWithMeta) {
    await buildControllerRoutes(info, typeMetadata, ctx, schemas, paths);
  }

  return {
    doc: {
      openapi: '3.1.0',
      info: {
        title: options.title ?? 'Zelt API',
        version: options.version ?? '0.0.0',
      },
      paths,
      components: { schemas },
    },
    warnings,
  };
};

const writeIfChanged = async (path: string, content: string): Promise<boolean> => {
  if (existsSync(path)) {
    const existing = await readFile(path, 'utf8');
    if (existing === content) return false;
  }
  await writeFile(path, content, 'utf8');
  return true;
};

/** @throws {ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError | Error} */
export const generateOpenApi = async (
  app: HttpModuleRef,
  options: GenerateOpenApiOptions,
): Promise<GenerateOpenApiResult> => {
  const distDir = resolve(options.distDir);
  await mkdir(distDir, { recursive: true });

  const { doc: openApiDoc, warnings } = await buildOpenApiDoc(app, options);
  const openApiContent = `${JSON.stringify(openApiDoc, null, 2)}\n`;
  const openApiPath = resolve(distDir, 'openapi.json');

  const changed = await writeIfChanged(openApiPath, openApiContent);

  return { changed, warnings };
};
