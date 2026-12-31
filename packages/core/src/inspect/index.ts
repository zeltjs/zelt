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

export const createResponseInspector = (cached: CachedProgram) => {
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
  return (route: ResolvedRoute): ResponseSource[] => {
    const signature = signatureOf(route.controller, String(route.methodName));
    const { middlewares, errorHandlers, fallback } = routeResponseSources(route);
    const sources: ResponseSource[] = [
      {
        source: 'controller',
        responses: read(
          signature && checker.getAwaitedType(signature.getReturnType()),
          'controller',
        ),
      },
    ];
    for (const cls of middlewares) {
      sources.push({
        source: `middleware:${cls.name}`,
        responses: read(returns(cls, 'use'), 'middleware'),
      });
    }
    for (const cls of errorHandlers) {
      const type = returns(cls, 'onError');
      sources.push({ source: `errorHandler:${cls.name}`, responses: read(type, 'errorHandler') });
      if (type && !checker.isTypeAssignableTo(checker.getUndefinedType(), type)) return sources;
    }
    sources.push({
      source: `errorHandler:${fallback.name}`,
      responses: read(returns(fallback, 'onError'), 'errorHandler'),
    });
    if (usesBody(signature))
      sources.push({ source: 'request', responses: read(requestErrors, 'request') });
    return sources;
  };
};
