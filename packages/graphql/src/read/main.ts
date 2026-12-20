export type TypeReader = {
  readonly checker: import('typescript').TypeChecker;
  readonly ts: typeof import('typescript');
};

type Type = import('typescript').Type;
export const awaited = (type: Type, reader: TypeReader): Type =>
  reader.checker.getAwaitedType(type) ?? type;

export const isPromiseLike = (type: Type, reader: TypeReader): boolean =>
  awaited(type, reader) !== type;
