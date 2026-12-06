import type { Result } from 'neverthrow';
import { err, ok } from 'neverthrow';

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
  LinkedMethodInfo,
  OpaqueTypeReader,
} from './inspect.types';
import type { LinkedTypeExtractor, LinkedTypeReader } from './linked-type-extractor.lib';
import { createLinkedTypeExtractor } from './linked-type-extractor.lib';
import { resolvePosition } from './position.lib';
import type { CachedProgram } from './program-cache.lib';

type TSClassDeclaration = import('typescript').ClassDeclaration;

type Reader = Pick<CachedProgram, 'checker' | 'ts'> & {
  readonly classNode: TSClassDeclaration;
  readonly extractor: LinkedTypeReader;
};

type MethodTypes = Pick<LinkedMethodInfo, 'params' | 'returnType'>;

const untyped: MethodTypes = { params: [], returnType: { kind: 'unknown' } };

const readMethodTypes = (m: StoredMethodMeta, reader: Reader): MethodTypes => {
  const { classNode, checker, extractor, ts } = reader;
  if (typeof m.name !== 'string') return untyped;
  const method = findMethodInClass(classNode, { ...m, name: m.name }, ts, checker);
  const signature = method && methodSignature(method, ts, checker);
  if (!method || !signature) return untyped;
  return {
    params: signature.getParameters().map((param) => ({
      name: param.getName(),
      type: extractor.extractType(checker.getTypeOfSymbol(param)),
      pos: paramPosition(param, ts),
    })),
    returnType: extractor.extractType(signature.getReturnType()),
  };
};

// The identity of a type is the number its object got from one extractor, so every class read
// from one program shares the extractor: two classes that return one type then agree on it.
const extractors = new WeakMap<CachedProgram['checker'], LinkedTypeExtractor>();

const extractorOf = (program: CachedProgram): LinkedTypeExtractor => {
  const known = extractors.get(program.checker);
  if (known) return known;
  const extractor = createLinkedTypeExtractor(program.ts, program.checker);
  extractors.set(program.checker, extractor);
  return extractor;
};

/**
 * Reads a decorated class like `getTypeMetadata`, with every declared type expanded once and
 * referenced afterwards, so recursive types are finite and a shared type is read once.
 *
 * The class is read in the caller's `program`, so the types are the ones the caller's own checker
 * holds. A type that `readOpaque` claims is recorded as `opaque` and not read any further.
 */
export const getLinkedTypeMetadata = <T extends object>(
  cls: new (...args: unknown[]) => T,
  program: CachedProgram,
  readOpaque?: OpaqueTypeReader,
): Result<LinkedClassMetadata, InspectError> => {
  const resolved = resolveStoredMeta(cls);
  if (!resolved.ok) return err(resolved.error);
  const { storedMeta } = resolved.value;

  const declaration = resolveClassDeclaration(cls, storedMeta.trace, program);
  if (declaration.isErr()) return err(declaration.error);
  const reader: Reader = {
    checker: program.checker,
    ts: program.ts,
    classNode: declaration.value.node,
    extractor: readOpaque ? extractorOf(program).reading(readOpaque) : extractorOf(program),
  };
  return ok({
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
};
