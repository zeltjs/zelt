import { extractGraphqlArgsRef } from '../arguments/main';
import { readDirectOutput } from './direct.lib';
import type { MethodTypeNames } from './method.types';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
const isNullishTsType = (type: TSType, ts: TS): boolean => {
  const flags = type.getFlags();
  return (flags & ts.TypeFlags.Null) !== 0 || (flags & ts.TypeFlags.Undefined) !== 0;
};

// Unwraps with the checker, as the output reader does, so `PromiseLike<T>` and aliased promises
// name `T` rather than the promise type.
const unwrapPromiseType = (type: TSType, checker: TSTypeChecker): TSType =>
  checker.getAwaitedType(type) ?? type;

const getNamedTypeFromUnion = (
  members: readonly TSType[],
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSType>,
): string | undefined => {
  for (const member of members) {
    if (isNullishTsType(member, ts)) continue;
    const name = getNamedTypeFromTsType(member, checker, ts, seen);
    if (name) return name;
  }
  return undefined;
};

const getOwnTypeName = (type: TSType): string | undefined => {
  const aliasName = type.aliasSymbol?.getName();
  if (aliasName) return aliasName;

  const symbolName = type.getSymbol()?.getName();
  return symbolName && symbolName !== '__type' ? symbolName : undefined;
};

const getNamedTypeFromTsType = (
  type: TSType,
  checker: TSTypeChecker,
  ts: TS,
  seen: ReadonlySet<TSType> = new Set(),
): string | undefined => {
  // A recursive array type (`type Loop = Loop[]`) would otherwise be unwrapped forever.
  if (seen.has(type)) return undefined;
  const unwrapped = unwrapPromiseType(type, checker);

  if (unwrapped.isUnion()) {
    const fromMembers = getNamedTypeFromUnion(
      unwrapped.types,
      checker,
      ts,
      new Set([...seen, type]),
    );
    if (fromMembers) return fromMembers;
  }

  if (checker.isArrayType(unwrapped)) {
    const itemType = checker.getIndexTypeOfType(unwrapped, ts.IndexKind.Number);
    return itemType
      ? getNamedTypeFromTsType(itemType, checker, ts, new Set([...seen, type]))
      : undefined;
  }

  return getOwnTypeName(unwrapped);
};

// Read through the instance type so methods inherited from a base class are found too.
const findMethodSymbol = (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
): import('typescript').Symbol | undefined => {
  const classSymbol = classNode.name ? checker.getSymbolAtLocation(classNode.name) : undefined;
  if (!classSymbol) return undefined;
  return checker.getPropertyOfType(checker.getDeclaredTypeOfSymbol(classSymbol), methodName);
};

const implementation = (method: import('typescript').Symbol, ts: TS) =>
  method.declarations?.filter(ts.isMethodDeclaration).find((d) => d.body);
/** @throws {Error} */
export const getMethodTypeNames = (
  classNode: TSClassDeclaration,
  methodName: string,
  checker: TSTypeChecker,
  ts: TS,
  model: boolean,
): MethodTypeNames | undefined => {
  const method = findMethodSymbol(classNode, methodName, checker);
  if (!method) return undefined;
  const node = implementation(method, ts);
  if (!node) return undefined;
  const argsSchemaRef = extractGraphqlArgsRef(node, node.getSourceFile(), ts);
  if (model)
    return {
      argsSchemaRef,
      parentTypeName: undefined,
      returnTypeName: undefined,
      returnType: undefined,
    };
  const [signature] = checker.getTypeOfSymbol(method).getCallSignatures();
  if (!signature) return undefined;
  const tsReturnType = signature.getReturnType();
  const firstParam = signature.getParameters()[0];
  const result = readDirectOutput(tsReturnType, { checker, ts });
  if (result.kind === 'rejected') throw new Error(`${methodName}: ${result.reason}`);
  return {
    argsSchemaRef,
    returnTypeName: getNamedTypeFromTsType(tsReturnType, checker, ts),
    parentTypeName: firstParam
      ? getNamedTypeFromTsType(checker.getTypeOfSymbol(firstParam), checker, ts)
      : undefined,
    returnType: result.value,
  };
};
