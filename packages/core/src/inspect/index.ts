import type { CachedProgram, SourceContext, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import {
  createTypeExtractor,
  getClassInstanceType,
  getExportedType,
} from '@zeltjs/decorator-metadata/inspect';
import { routeResponseSources } from '../features/http/route-responses.feature';
import type { ResolvedRoute } from '../features/http/routing';
import type { TypedResponseInfo } from './response-contracts.lib';
import { hasReplyBrand, responseContracts } from './response-contracts.lib';

export { responseContracts, type TypedResponseInfo } from './response-contracts.lib';

type Type = ReturnType<CachedProgram['checker']['getTypeAtLocation']>;
export type ResponseSource = {
  readonly source: string;
  readonly responses: readonly (TypedResponseInfo | null)[];
};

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

const createBranchReader = (cached: CachedProgram, execution: Type | undefined) => {
  const { checker, ts } = cached;
  const { extractType } = createTypeExtractor(ts, checker, 'always');
  const responseSymbol = checker.resolveName('Response', undefined, ts.SymbolFlags.Type, false);
  const native = responseSymbol && checker.getDeclaredTypeOfSymbol(responseSymbol);
  const allStatuses = getExportedType(cached, '@zeltjs/core', 'HttpStatusCode');
  const hasOpenStatus = (type: Type) => {
    const status = type.getProperty('status');
    if (!status || !allStatuses || !hasReplyBrand(type.getProperties())) return false;
    return checker.isTypeAssignableTo(allStatuses, checker.getTypeOfSymbol(status));
  };
  const isNativeResponse = (type: Type) => native && checker.isTypeAssignableTo(type, native);
  const extract = (type: Type, kind: string): TypeInfo[] => {
    if (type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return [{ kind: 'unknown' }];
    if (kind === 'middleware' && execution && checker.isTypeAssignableTo(type, execution))
      return [];
    if (isNativeResponse(type) || hasOpenStatus(type)) return [{ kind: 'unknown' }];
    return [extractType(type)];
  };
  const branches = (
    type: Type,
    kind: 'controller' | 'middleware' | 'errorHandler' | 'request',
  ): TypeInfo[] => {
    if (type.isUnion()) return type.types.flatMap((item) => branches(item, kind));
    if (type.flags & ts.TypeFlags.Never) return [];
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))
      return kind === 'controller' ? [{ kind: 'primitive', type: 'undefined' }] : [];
    return extract(type, kind);
  };
  return branches;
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
  ): Promise<Failure | { ok: true; fallback: boolean }> => {
    for (const group of groups) {
      for (const cls of group) {
        const type = await methods.returns(cls, 'onError');
        if (!type) return missing(`${cls.name}.onError`);
        if (type.flags & cached.ts.TypeFlags.Never) break;
        if (!(type.flags & (cached.ts.TypeFlags.Void | cached.ts.TypeFlags.Undefined)))
          handlers.add(cls);
        if (!cached.checker.isTypeAssignableTo(cached.checker.getUndefinedType(), type))
          return { ok: true, fallback: false };
      }
    }
    return { ok: true, fallback: true };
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
): ResponsePlan => ({
  middlewares: sources.middlewares.map((m) => m.middleware),
  handlers,
  fallback,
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
    return { ok: true, value: responsePlan(sources, [...handlers], fallback) };
  };
};

type Inspection = { ok: true; value: ResponseSource[] } | Failure;
const readPlan = (cached: CachedProgram, methods: Methods) => {
  const { checker } = cached;
  const execution = getExportedType(cached, '@zeltjs/core', 'HttpExecutionResult');
  const branches = createBranchReader(cached, execution);
  const requestErrors = getExportedType(cached, '@zeltjs/core', 'RequestErrorReply');
  const read = (type: Type, kind: Parameters<typeof branches>[1]) =>
    branches(type, kind).flatMap((branch) => responseContracts(branch, kind));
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
      plan.fallback === 'controller' &&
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
