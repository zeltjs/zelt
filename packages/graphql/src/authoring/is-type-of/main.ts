import type { MethodDecoratorFn } from '@zeltjs/decorator-metadata';
import { createMethodDecorator } from '@zeltjs/decorator-metadata';
import type { Result, TypeReader } from '../../read/main';
import { ok, rejected } from '../../read/main';

// Type arguments are erased at runtime. Codegen reads the marker from the decorator expression.
type MethodDeclaration = import('typescript').MethodDeclaration;
type Signature = import('typescript').Signature;
type Type = import('typescript').Type;

const markerName = '__zeltGraphqlIsTypeOf';
type TypeCheck<T> = MethodDecoratorFn & { readonly [markerName]?: T };
/** @throws {E} */
export const IsTypeOf = <T extends object>(): TypeCheck<T> =>
  createMethodDecorator({ kind: 'isTypeOf' } as const);

const targets = (node: MethodDeclaration, { checker, ts }: TypeReader) =>
  (ts.getDecorators(node) ?? []).flatMap(({ expression }) => {
    const type = checker.getTypeAtLocation(expression);
    const marker = checker.getPropertyOfType(type, markerName);
    if (!marker) return [];
    const target = checker.getNonNullableType(checker.getTypeOfSymbol(marker));
    return [target];
  });

const acceptsUnknown = (signature: Signature, reader: TypeReader): boolean => {
  const parameters = signature.getParameters();
  const [param] = parameters;
  return (
    parameters.length === 1 &&
    param !== undefined &&
    Boolean(reader.checker.getTypeOfSymbol(param).flags & reader.ts.TypeFlags.Unknown)
  );
};

export const readTypeCheck = (
  {
    declaration: node,
    signature,
    returnType,
  }: { declaration: MethodDeclaration; signature: Signature; returnType: Type },
  reader: TypeReader,
): Result<Type> => {
  const types = targets(node, reader);
  const [target] = types;
  if (types.length !== 1 || !target)
    return rejected('@IsTypeOf requires one concrete named object type');
  if (!acceptsUnknown(signature, reader))
    return rejected('@IsTypeOf requires one unknown parameter');
  if (returnType !== reader.checker.getBooleanType())
    return rejected('@IsTypeOf must return boolean or Promise<boolean>');
  return ok(target);
};
