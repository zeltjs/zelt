import { resolve } from 'node:path';

import type { ResultAsync } from 'neverthrow';
import { errAsync, okAsync } from 'neverthrow';

import { resolveClassDeclaration } from './class-declaration.lib';
import type { StoredMethodMeta } from './get-type-metadata.lib';
import {
  findMethodInClass,
  methodSignature,
  paramPosition,
  resolveStoredMeta,
} from './get-type-metadata.lib';
import type {
  InspectError,
  LinkedClassMetadata,
  LinkedInspectOptions,
  LinkedMethodInfo,
} from './inspect.types';
import type { LinkedTypeExtractor } from './linked-type-extractor.lib';
import { createLinkedTypeExtractor, declarationSourceOf } from './linked-type-extractor.lib';
import { resolvePosition } from './position.lib';
import type { CachedProgram, ProgramCacheError } from './program-cache.lib';
import { getOrCreateProgram } from './program-cache.lib';

type TSClassDeclaration = import('typescript').ClassDeclaration;

type Reader = Pick<CachedProgram, 'checker' | 'ts'> & {
  readonly classNode: TSClassDeclaration;
  readonly extractor: LinkedTypeExtractor;
};

type MethodTypes = Pick<
  LinkedMethodInfo,
  'params' | 'returnType' | 'declaration' | 'returnAnnotated'
>;

const untyped: MethodTypes = {
  params: [],
  returnType: { kind: 'unknown' },
  returnAnnotated: false,
};

const readMethodTypes = (m: StoredMethodMeta, reader: Reader): MethodTypes => {
  const { classNode, checker, extractor, ts } = reader;
  if (typeof m.name !== 'string') return untyped;
  const method = findMethodInClass(classNode, { ...m, name: m.name }, ts, checker);
  const signature = method && methodSignature(method, ts, checker);
  if (!method || !signature) return untyped;
  const returnType = signature.getReturnType();
  return {
    params: signature.getParameters().map((param) => ({
      name: param.getName(),
      type: extractor.extractType(checker.getTypeOfSymbol(param)),
      pos: paramPosition(param, ts),
    })),
    returnType: extractor.extractType(returnType),
    declaration: declarationSourceOf(method.node),
    returnAnnotated: extractor.denotes(method.node.type, returnType),
  };
};

/**
 * Reads a decorated class like `getTypeMetadata`, with every declared type expanded once and
 * referenced afterwards, so recursive types are finite and a shared type is read once.
 *
 * @throws {UnsupportedTypeScriptVersionError}
 */
export const getLinkedTypeMetadata = <T extends object>(
  cls: new (...args: unknown[]) => T,
  options?: LinkedInspectOptions,
): ResultAsync<LinkedClassMetadata, InspectError | ProgramCacheError> => {
  const resolved = resolveStoredMeta(cls);
  if (!resolved.ok) return errAsync(resolved.error);
  const { storedMeta } = resolved.value;

  return getOrCreateProgram(resolve(options?.tsconfig ?? './tsconfig.json')).andThen((cached) => {
    const declaration = resolveClassDeclaration(cls, storedMeta.trace, cached);
    if (declaration.isErr()) return errAsync<LinkedClassMetadata, InspectError>(declaration.error);
    const reader: Reader = {
      checker: cached.checker,
      ts: cached.ts,
      classNode: declaration.value.node,
      extractor: createLinkedTypeExtractor(cached.ts, cached.checker),
    };
    return okAsync({
      name: cls.name,
      pos: declaration.value.position,
      props: storedMeta.props,
      methods: storedMeta.methods.map((m) => ({
        name: m.name,
        pos: resolvePosition(m.trace),
        props: m.props,
        ...readMethodTypes(m, reader),
      })),
    });
  });
};
