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
import type { InspectError, LinkedClassMetadata, LinkedMethodInfo } from './inspect.types';
import type { LinkedTypeExtractor } from './linked-type-extractor.lib';
import { createLinkedTypeExtractor, declarationSourceOf } from './linked-type-extractor.lib';
import { resolvePosition } from './position.lib';
import type { CachedProgram } from './program-cache.lib';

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
 * The class is read in the caller's `program`, so what the caller looks up by the locations in
 * the result is the code those locations were taken from.
 */
export const getLinkedTypeMetadata = <T extends object>(
  cls: new (...args: unknown[]) => T,
  program: CachedProgram,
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
    extractor: extractorOf(program),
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
