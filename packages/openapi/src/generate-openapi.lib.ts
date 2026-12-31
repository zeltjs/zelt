import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { HttpStaticCapabilities } from '@zeltjs/core';
import { resolveRoutes, ZeltDecoratorUsageError, ZeltPluginConfigurationError } from '@zeltjs/core';
import type {
  ClassMetadata,
  InspectOptions,
  MethodInfo,
  ParamInfo,
  TypeInfo,
} from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';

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
};

export type ControllerClass = new (...args: never[]) => object;

type InspectableClass = new (...args: unknown[]) => object;

function toInspectableClass(cls: ControllerClass): InspectableClass;
function toInspectableClass(cls: ControllerClass): unknown {
  return cls;
}

export type ControllerRouteInfo = {
  readonly basePath: string;
  readonly name: string;
  readonly routes: readonly RouteInfo[];
};

type ControllerRouteInfoWithSource = ControllerRouteInfo & { readonly sourceFile: string };

export type GenerateOpenApiOptions = {
  readonly distDir: string;
  readonly tsconfig?: string;
  readonly title?: string;
  readonly version?: string;
  readonly schemaAdapter?: SchemaAdapter;
  readonly schemaResolver?: SchemaResolver;
};

export type GenerateOpenApiResult = {
  readonly changed: boolean;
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

const isVoidType = (type: TypeInfo): boolean =>
  type.kind === 'primitive' && type.type === 'undefined';

const VALIDATION_ERROR_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    code: { const: 'VALIDATION_FAILED' },
    issues: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          message: { type: 'string' },
          path: { type: 'array', items: { type: ['string', 'number'] } },
        },
        required: ['message', 'path'],
      },
    },
  },
  required: ['code', 'issues'],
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

type TypedResponseInfo = {
  readonly body: TypeInfo;
  readonly status: number;
  readonly format: string;
};

const literalProperty = (type: TypeInfo, name: string): string | number | boolean | undefined => {
  if (type.kind !== 'object') return undefined;
  const property = type.properties.find((candidate) => candidate.name === name);
  return property?.type.kind === 'literal' ? property.type.value : undefined;
};

const responseProperties = (
  type: Extract<TypeInfo, { kind: 'object' }>,
  bodyKey: string,
  statusKey: string,
  formatKey: string,
): TypedResponseInfo | undefined => {
  const body = type.properties.find((property) => property.name === bodyKey)?.type;
  const status = literalProperty(type, statusKey);
  const format = literalProperty(type, formatKey);
  if (!body || typeof status !== 'number' || typeof format !== 'string') return undefined;
  return { body, status, format };
};

const typedResponseInfo = (type: TypeInfo): TypedResponseInfo | undefined => {
  if (type.kind !== 'object') return undefined;
  const branded = type.properties.some((property) =>
    property.name.startsWith('__@HTTP_REPLY_BRAND@'),
  );
  return branded
    ? responseProperties(type, 'body', 'status', 'format')
    : responseProperties(type, '_data', '_status', '_format');
};

const flattenResponseTypes = (type: TypeInfo): readonly TypeInfo[] => {
  if (type.kind === 'promise') return flattenResponseTypes(type.inner);
  if (type.kind === 'union') return type.types.flatMap(flattenResponseTypes);
  return [type];
};

const responseContentType = (format: string): string | undefined => {
  if (format === 'json') return 'application/json';
  if (format === 'text' || format === 'streamText') return 'text/plain';
  if (format === 'sse') return 'text/event-stream';
  return format === 'body' || format === 'stream' ? 'application/octet-stream' : undefined;
};

const normalizeResponseType = (type: TypeInfo): TypedResponseInfo => {
  const typed = typedResponseInfo(type);
  if (typed) return typed;
  return { body: type, status: 200, format: 'json' };
};

const buildResponseEntry = (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  responseType: TypeInfo,
  suffix: string,
  schemas: SchemaMap,
): readonly [string, unknown] => {
  const normalized = normalizeResponseType(responseType);
  const status = String(normalized.status);
  const { schema } = typeInfoToJsonSchema(normalized.body);
  const contentType = responseContentType(normalized.format);
  if (Object.keys(schema).length === 0 || !contentType) {
    return [status, { description: 'OK' }];
  }
  const refName = `${controller.name}_${route.methodName}_Response${suffix}`;
  schemas[refName] = schema;
  return [
    status,
    {
      description: 'OK',
      content: { [contentType]: { schema: { $ref: `#/components/schemas/${refName}` } } },
    },
  ];
};

export const buildResponseSchemaFromTypeInfo = (
  controller: ControllerRouteInfo,
  route: RouteInfo,
  methodInfo: MethodInfo | undefined,
  schemas: SchemaMap,
): Record<string, unknown> => {
  if (!methodInfo || isVoidType(methodInfo.returnType)) {
    return { '200': { description: 'OK' } };
  }

  const responseTypes = flattenResponseTypes(methodInfo.returnType);
  const responses: Record<string, unknown> = {};
  for (const [index, responseType] of responseTypes.entries()) {
    const typed = typedResponseInfo(responseType);
    const status = String(typed?.status ?? 200);
    const suffix = responseTypes.length > 1 ? `_${status}_${index}` : '';
    const [responseStatus, response] = buildResponseEntry(
      controller,
      route,
      responseType,
      suffix,
      schemas,
    );
    responses[responseStatus] = response;
  }
  return responses;
};

type SchemaContext = {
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

  const responses = buildResponseSchemaFromTypeInfo(controller, route, methodInfo, schemas);
  if (ref.kind !== 'none') {
    schemas['ValidationErrorBody'] = VALIDATION_ERROR_SCHEMA;
    responses['400'] ??= {
      description: 'Validation failed',
      content: {
        'application/json': { schema: { $ref: '#/components/schemas/ValidationErrorBody' } },
      },
    };
  }
  op['responses'] = responses;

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
const groupRoutes = (app: HttpStaticCapabilities) => {
  const byClass = new Map<ControllerClass, { basePath: string; routes: RouteInfo[] }>();
  for (const { controller, basePath, method, path, fullPath, methodName } of resolveRoutes(app)) {
    if (typeof methodName !== 'string')
      throw new ZeltPluginConfigurationError({
        pluginName: 'openapi',
        reason: 'invalid_app',
        details: `${method} ${fullPath} uses ${controller.name}[${String(methodName)}]. Use a string method name for OpenAPI generation.`,
      });
    const routes = byClass.get(controller)?.routes ?? [];
    routes.push({ method, path, fullPath, methodName });
    byClass.set(controller, { basePath, routes });
  }
  return byClass;
};
const buildInspectOptions = (options: GenerateOpenApiOptions): InspectOptions =>
  options.tsconfig
    ? { tsconfig: options.tsconfig, expandStrategy: 'always' }
    : { expandStrategy: 'always' };

/** @throws {ZeltPluginConfigurationError | ZeltRouteConfigurationError | ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError} */
const resolveControllersWithMetadata = async (
  app: HttpStaticCapabilities,
  options: GenerateOpenApiOptions,
): Promise<readonly ControllerWithMeta[]> => {
  const results: ControllerWithMeta[] = [];
  const inspectOptions = buildInspectOptions(options);

  const byClass = groupRoutes(app);
  const schemaNames = new Set<string>();
  for (const [cls, { basePath, routes }] of byClass) {
    let name = cls.name;
    for (let suffix = 2; schemaNames.has(name); suffix++) name = `${cls.name}_${suffix}`;
    schemaNames.add(name);
    const info = { name, routes, basePath };
    const typeMetadataResult = await getTypeMetadata(toInspectableClass(cls), inspectOptions);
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

/** @throws {ZeltDecoratorUsageError | UnsupportedTypeScriptVersionError | Error} */
const buildOpenApiDoc = async (
  app: HttpStaticCapabilities,
  options: GenerateOpenApiOptions,
): Promise<OpenApiDoc> => {
  const schemas: SchemaMap = {};
  const paths: Record<string, PathItem> = {};

  const tsconfigPath = resolve(options.tsconfig ?? 'tsconfig.json');
  const programResult = await getOrCreateProgram(tsconfigPath);
  if (programResult.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${programResult.error.message}`);
  }
  const { program, ts } = programResult.value;
  const ctx: SchemaContext = {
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
    openapi: '3.1.0',
    info: {
      title: options.title ?? 'Zelt API',
      version: options.version ?? '0.0.0',
    },
    paths,
    components: { schemas },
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
  app: HttpStaticCapabilities,
  options: GenerateOpenApiOptions,
): Promise<GenerateOpenApiResult> => {
  const distDir = resolve(options.distDir);
  await mkdir(distDir, { recursive: true });

  const openApiDoc = await buildOpenApiDoc(app, options);
  const openApiContent = `${JSON.stringify(openApiDoc, null, 2)}\n`;
  const openApiPath = resolve(distDir, 'openapi.json');

  const changed = await writeIfChanged(openApiPath, openApiContent);

  return { changed };
};
