import type { CachedProgram, SourceContext, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import {
  createTypeExtractor,
  getClassInstanceType,
  getExportedType,
} from '@zeltjs/decorator-metadata/inspect';
import { match } from 'ts-pattern';
import { StrictErrorHandler } from '../features/http/error/strict.error-handler';
import type { HttpReplyFormat } from '../features/http/response/http-reply.types';
import { routeResponseSources } from '../features/http/route-responses.feature';
import type { ResolvedRoute } from '../features/http/routing';
import type { ResponseSource, TypedResponseInfo } from './response-contracts.lib';
import { hasReplyBrand, parseHttpReplyFormat } from './response-contracts.lib';

export {
  type ResponseSource,
  responseContracts,
  summarizeUnknownResponses,
  type TypedResponseInfo,
  type UnknownResponseSummary,
} from './response-contracts.lib';

type Type = ReturnType<CachedProgram['checker']['getTypeAtLocation']>;
type ResponseKind = 'controller' | 'middleware' | 'errorHandler' | 'request';

export const requestBrand = (
  type: Type,
  ts: CachedProgram['ts'],
): ReturnType<Type['getProperty']> =>
  type
    .getProperties()
    .find((property) =>
      property.declarations?.some(
        (decl) =>
          ts.isPropertySignature(decl) &&
          ts.isComputedPropertyName(decl.name) &&
          ts.isIdentifier(decl.name.expression) &&
          decl.name.expression.text === '__zeltRequestBodyBrand',
      ),
    );

const extractStatusCodes = (type: Type): number[] | null => {
  if (type.isUnion()) {
    const codes: number[] = [];
    for (const member of type.types) {
      const part = extractStatusCodes(member);
      if (!part) return null;
      codes.push(...part);
    }
    return codes;
  }
  return type.isNumberLiteral() ? [type.value] : null;
};

const extractReplyFormat = (type: Type): HttpReplyFormat | undefined =>
  type.isStringLiteral() ? parseHttpReplyFormat(type.value) : undefined;

const extractJsonBody = (
  bodyType: Type,
  ts: CachedProgram['ts'],
  extractType: (t: Type) => TypeInfo,
): TypeInfo =>
  bodyType.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)
    ? { kind: 'unknown' }
    : extractType(bodyType);

const extractTextBody = (bodyType: Type): TypeInfo =>
  bodyType.isStringLiteral()
    ? { kind: 'literal', value: bodyType.value }
    : { kind: 'primitive', type: 'string' };

const extractWireBody = (
  format: HttpReplyFormat,
  bodyType: Type,
  ts: CachedProgram['ts'],
  extractType: (t: Type) => TypeInfo,
): TypeInfo =>
  match(format)
    .with('json', () => extractJsonBody(bodyType, ts, extractType))
    .with('text', () => extractTextBody(bodyType))
    .with('streamText', 'sse', 'body', 'stream', () => ({
      kind: 'primitive' as const,
      type: 'string' as const,
    }))
    .with('empty', 'redirect', () => ({
      kind: 'primitive' as const,
      type: 'undefined' as const,
    }))
    .exhaustive();

const replyKeysOf = (type: Type): readonly [string, string, string] | undefined => {
  if (hasReplyBrand(type.getProperties())) return ['body', 'format', 'status'];
  if (type.getProperty('_status') && type.getProperty('_format') && type.getProperty('_data'))
    return ['_data', '_format', '_status'];
  return undefined;
};

const readStatusCodes = (
  checker: CachedProgram['checker'],
  allStatuses: Type | undefined,
  statusProp: ReturnType<Type['getProperty']>,
): number[] | null => {
  if (!statusProp) return null;
  const statusType = checker.getTypeOfSymbol(statusProp);
  if (allStatuses && checker.isTypeAssignableTo(allStatuses, statusType)) return null;
  return extractStatusCodes(statusType);
};

const readReplyMeta = (
  checker: CachedProgram['checker'],
  allStatuses: Type | undefined,
  formatProp: ReturnType<Type['getProperty']>,
  statusProp: ReturnType<Type['getProperty']>,
) => {
  const codes = readStatusCodes(checker, allStatuses, statusProp);
  const format = formatProp && extractReplyFormat(checker.getTypeOfSymbol(formatProp));
  return codes?.length && format ? { codes, format } : undefined;
};

const createContractReader = (cached: CachedProgram, execution: Type | undefined) => {
  const { checker, ts } = cached;
  const { extractType } = createTypeExtractor(ts, checker, 'always');
  const responseSymbol = checker.resolveName('Response', undefined, ts.SymbolFlags.Type, false);
  const native = responseSymbol && checker.getDeclaredTypeOfSymbol(responseSymbol);
  const allStatuses = getExportedType(cached, '@zeltjs/core', 'HttpStatusCode');

  const readReply = (
    type: Type,
    keys: readonly [string, string, string],
  ): (TypedResponseInfo | null)[] => {
    const [bodyProp, formatProp, statusProp] = keys.map((key) => type.getProperty(key));
    const meta = bodyProp && readReplyMeta(checker, allStatuses, formatProp, statusProp);
    if (!bodyProp || !meta) return [null];
    const body = extractWireBody(meta.format, checker.getTypeOfSymbol(bodyProp), ts, extractType);
    return meta.codes.map((status) => ({ body, status, format: meta.format }));
  };

  const isOpaqueOrNative = (type: Type) =>
    Boolean(type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) ||
    Boolean(native && checker.isTypeAssignableTo(type, native));

  const isMiddlewarePassThrough = (type: Type, kind: ResponseKind) =>
    kind === 'middleware' && Boolean(execution && checker.isTypeAssignableTo(type, execution));

  const readSingle = (type: Type, kind: ResponseKind): (TypedResponseInfo | null)[] => {
    if (isOpaqueOrNative(type)) return [null];
    if (isMiddlewarePassThrough(type, kind)) return [];
    const replyKeys = replyKeysOf(type);
    if (replyKeys) return readReply(type, replyKeys);
    if (kind !== 'controller') return [null];
    const body = extractType(type);
    return body.kind === 'unknown' ? [null] : [{ body, status: 200, format: 'json' }];
  };

  const read = (type: Type, kind: ResponseKind): (TypedResponseInfo | null)[] => {
    if (type.isUnion()) return type.types.flatMap((item) => read(item, kind));
    if (type.flags & ts.TypeFlags.Never) return [];
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))
      return kind === 'controller'
        ? [{ body: { kind: 'primitive', type: 'undefined' }, status: 200, format: 'json' }]
        : [];
    return readSingle(type, kind);
  };

  return read;
};

type Methods = ReturnType<typeof createMethods>;
type Class = new (...args: never[]) => object;
type Sources = ReturnType<typeof routeResponseSources>;
type Handler = Sources['errorHandlers'][number][number];

const createMethods = (cached: CachedProgram, context: SourceContext) => {
  const { checker } = cached;
  const classes = new Map<Class, ReturnType<typeof getClassInstanceType>>();
  const signatureOf = async (cls: Class, method: string) => {
    const instance = classes.get(cls) ?? getClassInstanceType(cls, cached, context);
    classes.set(cls, instance);
    const member = (await instance)?.getProperty(method);
    return member && checker.getTypeOfSymbol(member).getCallSignatures().at(-1);
  };
  const returns = async (cls: Class, method: string) => {
    const sig = await signatureOf(cls, method);
    return sig && checker.getAwaitedType(sig.getReturnType());
  };
  return { signatureOf, returns };
};

export type ResponsePlan = {
  readonly middlewares: readonly Sources['middlewares'][number]['middleware'][];
  readonly handlers: readonly Handler[];
  readonly fallback: 'controller' | 'middleware' | 'none';
  readonly requestErrors: boolean;
};
type Failure = { ok: false; message: string };
type PlanResult = { ok: true; value: ResponsePlan } | Failure;
const missing = (name: string): Failure => ({
  ok: false,
  message: `Cannot resolve HTTP contract for ${name}`,
});

const chainReader =
  (cached: CachedProgram, methods: Methods) =>
  async (
    groups: Sources['errorHandlers'],
    handlers: Set<Handler>,
  ): Promise<Failure | { ok: true; fallback: boolean; requestErrors: boolean }> => {
    for (const group of groups) {
      for (const cls of group) {
        const type = await methods.returns(cls, 'onError');
        if (!type) return missing(`${cls.name}.onError`);
        if (type.flags & cached.ts.TypeFlags.Never) break;
        if (!(type.flags & (cached.ts.TypeFlags.Void | cached.ts.TypeFlags.Undefined)))
          handlers.add(cls);
        if (!cached.checker.isTypeAssignableTo(cached.checker.getUndefinedType(), type))
          return { ok: true, fallback: false, requestErrors: cls === StrictErrorHandler };
      }
    }
    return { ok: true, fallback: true, requestErrors: true };
  };

export const createResponsePlanner = (cached?: CachedProgram, context: SourceContext = {}) =>
  cached
    ? plannerFor(cached, createMethods(cached, context))
    : async (sources: Sources): Promise<PlanResult> => {
        if (sources.errorHandlers.length) return missing('onError (TypeScript program required)');
        return { ok: true, value: responsePlan(sources, [], 'controller') };
      };

const responsePlan = (
  sources: Sources,
  handlers: readonly Handler[],
  fallback: ResponsePlan['fallback'],
  requestErrors = true,
): ResponsePlan => ({
  middlewares: sources.middlewares.map((m) => m.middleware),
  handlers,
  fallback,
  requestErrors,
});

const plannerFor = (cached: CachedProgram, methods: Methods) => {
  const inspect = chainReader(cached, methods);
  return async (sources: Sources): Promise<PlanResult> => {
    const { middlewares, errorHandlers } = sources;
    const handlers = new Set<Handler>();
    const controller = await inspect(errorHandlers, handlers);
    if (!controller.ok) return controller;
    let fallback: ResponsePlan['fallback'] = controller.fallback ? 'controller' : 'none';
    for (const source of middlewares) {
      const result = await inspect(source.errorHandlers, handlers);
      if (!result.ok) return result;
      if (result.fallback && !controller.fallback) fallback = 'middleware';
    }
    return {
      ok: true,
      value: responsePlan(sources, [...handlers], fallback, controller.requestErrors),
    };
  };
};

type Inspection = { ok: true; value: ResponseSource[] } | Failure;
const readPlan = (cached: CachedProgram, methods: Methods) => {
  const { checker } = cached;
  const execution = getExportedType(cached, '@zeltjs/core', 'HttpExecutionResult');
  const read = createContractReader(cached, execution);
  const requestErrors = getExportedType(cached, '@zeltjs/core', 'RequestErrorReply');
  const readDependencies = async (plan: ResponsePlan, fallback: Handler): Promise<Inspection> => {
    const value: ResponseSource[] = [];
    for (const cls of plan.middlewares) {
      if (!execution) return missing('HttpExecutionResult');
      const result = await methods.returns(cls, 'use');
      if (!result) return missing(`${cls.name}.use`);
      value.push({ source: `middleware:${cls.name}`, responses: read(result, 'middleware') });
    }
    const handlers = plan.fallback === 'none' ? plan.handlers : [...plan.handlers, fallback];
    for (const cls of handlers) {
      const result = await methods.returns(cls, 'onError');
      if (!result) return missing(`${cls.name}.onError`);
      value.push({ source: `errorHandler:${cls.name}`, responses: read(result, 'errorHandler') });
    }
    return { ok: true, value };
  };
  return async (
    route: ResolvedRoute,
    plan: ResponsePlan,
    fallback: Handler,
  ): Promise<Inspection> => {
    const name = String(route.methodName);
    const signature = await methods.signatureOf(route.controller, name);
    const type = signature && checker.getAwaitedType(signature.getReturnType());
    if (!type) return missing(`${route.controller.name}.${name}`);
    const value: ResponseSource[] = [{ source: 'controller', responses: read(type, 'controller') }];
    const other = await readDependencies(plan, fallback);
    if (!other.ok) return other;
    value.push(...other.value);
    if (
      plan.requestErrors &&
      signature
        .getParameters()
        .some((param) =>
          requestBrand(checker.getNonNullableType(checker.getTypeOfSymbol(param)), cached.ts),
        )
    ) {
      if (!requestErrors) return missing('RequestErrorReply');
      value.push({ source: 'request', responses: read(requestErrors, 'request') });
    }
    return { ok: true, value };
  };
};

export const createResponseInspector = (cached: CachedProgram, context: SourceContext = {}) => {
  const methods = createMethods(cached, context);
  const planner = plannerFor(cached, methods);
  const inspect = readPlan(cached, methods);
  return async (route: ResolvedRoute): Promise<Inspection> => {
    const sources = routeResponseSources(route);
    const plan = await planner(sources);
    return plan.ok ? inspect(route, plan.value, sources.fallback) : plan;
  };
};
