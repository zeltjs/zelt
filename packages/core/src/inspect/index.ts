import type { CachedProgram, TypeInfo } from '@zeltjs/decorator-metadata/inspect';
import {
  createTypeExtractor,
  getClassInstanceType,
  getExportedType,
} from '@zeltjs/decorator-metadata/inspect';
import { routeResponseSources } from '../features/http/route-responses.feature';
import type { ResolvedRoute } from '../features/http/routing';
import type { TypedResponseInfo } from './response-contracts.lib';
import { responseContracts } from './response-contracts.lib';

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

const createBranchReader = (cached: CachedProgram) => {
  const { checker, ts } = cached;
  const { extractType } = createTypeExtractor(ts, checker, 'always');
  const execution = getExportedType(cached, '@zeltjs/core', 'HttpExecutionResult');
  const responseSymbol = checker.resolveName('Response', undefined, ts.SymbolFlags.Type, false);
  const native = responseSymbol && checker.getDeclaredTypeOfSymbol(responseSymbol);
  const extract = (type: Type, kind: string): TypeInfo[] => {
    if (type.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) return [{ kind: 'unknown' }];
    if (kind === 'middleware' && execution && checker.isTypeAssignableTo(type, execution))
      return [];
    if (native && checker.isTypeAssignableTo(type, native)) return [{ kind: 'unknown' }];
    return [extractType(type)];
  };
  const branches = (
    type: Type | undefined,
    kind: 'controller' | 'middleware' | 'errorHandler' | 'request',
  ): TypeInfo[] => {
    if (!type) return [{ kind: 'unknown' }];
    if (type.isUnion()) return type.types.flatMap((item) => branches(item, kind));
    if (type.flags & ts.TypeFlags.Never) return [];
    if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void))
      return kind === 'controller' ? [{ kind: 'primitive', type: 'undefined' }] : [];
    return extract(type, kind);
  };
  return branches;
};

const methodReader = (cached: CachedProgram) => (cls: { name: string }, method: string) => {
  const member = getClassInstanceType(cls, cached)?.getProperty(method);
  return member && cached.checker.getTypeOfSymbol(member).getCallSignatures().at(-1);
};

const createSourceReader = (cached: CachedProgram) => {
  const { checker } = cached;
  const branches = createBranchReader(cached);
  const requestErrors = getExportedType(cached, '@zeltjs/core', 'RequestErrorReply');
  const signatureOf = methodReader(cached);
  const returns = (cls: { name: string }, method: string) => {
    const signature = signatureOf(cls, method);
    return signature && checker.getAwaitedType(signature.getReturnType());
  };
  const read = (type: Type | undefined, kind: Parameters<typeof branches>[1]) =>
    branches(type, kind).flatMap((branch) => responseContracts(branch, kind));
  const usesBody = (signature: ReturnType<typeof signatureOf>) =>
    signature
      ?.getParameters()
      .some((param) =>
        requestBrand(checker.getNonNullableType(checker.getTypeOfSymbol(param)), cached.ts),
      );
  return { returns, read, usesBody, signatureOf, requestErrors };
};

const chainReader = (
  cached: CachedProgram,
  { returns, read }: ReturnType<typeof createSourceReader>,
) => {
  const inspectChain = (
    groups: ReturnType<typeof routeResponseSources>['errorHandlers'],
    sources: Map<object, ResponseSource>,
  ) => {
    for (const group of groups) {
      for (const cls of group) {
        const type = returns(cls, 'onError');
        if (!type) {
          sources.set(cls, { source: `errorHandler:${cls.name}`, responses: [null] });
          continue;
        }
        if (type.flags & cached.ts.TypeFlags.Never) break;
        sources.set(cls, {
          source: `errorHandler:${cls.name}`,
          responses: read(type, 'errorHandler'),
        });
        if (!cached.checker.isTypeAssignableTo(cached.checker.getUndefinedType(), type))
          return false;
      }
    }
    return true;
  };
  return inspectChain;
};

export const createResponseInspector = (cached: CachedProgram) => {
  const reader = createSourceReader(cached);
  const { returns, read, usesBody, signatureOf, requestErrors } = reader;
  const inspectChain = chainReader(cached, reader);
  return (route: ResolvedRoute): ResponseSource[] => {
    const { middlewares, errorHandlers, fallback } = routeResponseSources(route);
    const sources: ResponseSource[] = [
      {
        source: 'controller',
        responses: read(returns(route.controller, String(route.methodName)), 'controller'),
      },
    ];
    const handlers = new Map<object, ResponseSource>();
    const controllerFallback = inspectChain(errorHandlers, handlers);
    let needsFallback = controllerFallback;
    for (const { middleware, errorHandlers: groups } of middlewares) {
      sources.push({
        source: `middleware:${middleware.name}`,
        responses: read(returns(middleware, 'use'), 'middleware'),
      });
      if (inspectChain(groups, handlers)) needsFallback = true;
    }
    sources.push(...handlers.values());
    if (needsFallback)
      sources.push({
        source: `errorHandler:${fallback.name}`,
        responses: read(returns(fallback, 'onError'), 'errorHandler'),
      });
    if (controllerFallback && usesBody(signatureOf(route.controller, String(route.methodName))))
      sources.push({ source: 'request', responses: read(requestErrors, 'request') });
    return sources;
  };
};
