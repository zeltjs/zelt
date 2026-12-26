import type { Position, ValueReference } from '@zeltjs/decorator-metadata/inspect';
import { getValueReference } from '@zeltjs/decorator-metadata/inspect';

type TypeScriptModule = typeof import('typescript');
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;

export type ValidationTarget = 'json' | 'form';

export type RequestSchemaRef =
  | {
      kind: 'named';
      readonly source: ValueReference;
      readonly target: ValidationTarget;
    }
  | { kind: 'unresolved'; readonly reason: 'target' | 'schema' }
  | { kind: 'none' };

const findParameterAtPosition = (
  sourceFile: TSSourceFile,
  offset: number,
  ts: TypeScriptModule,
): TSParameterDeclaration | undefined => {
  const visit = (node: import('typescript').Node): TSParameterDeclaration | undefined => {
    if (node.getStart() === offset && ts.isParameter(node)) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sourceFile);
};

const unwrap = (
  expr: import('typescript').Expression,
  ts: TypeScriptModule,
): import('typescript').Expression => {
  if (
    ts.isParenthesizedExpression(expr) ||
    ts.isAsExpression(expr) ||
    ts.isSatisfiesExpression(expr) ||
    ts.isNonNullExpression(expr) ||
    ts.isTypeAssertionExpression(expr)
  ) {
    return unwrap(expr.expression, ts);
  }
  return expr;
};

const requestBrand = (type: import('typescript').Type, ts: TypeScriptModule) =>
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

// A wrapper can return a branded accessor while taking unrelated arguments.
const directRequestArgument = (
  init: import('typescript').Expression,
  brand: import('typescript').Symbol,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): import('typescript').Expression | undefined => {
  if (!ts.isCallExpression(init)) return undefined;
  const signature = checker.getResolvedSignature(init)?.declaration;
  return signature && signature.getSourceFile() === brand.declarations?.[0]?.getSourceFile()
    ? init.arguments[0]
    : undefined;
};

const analyzeInitializer = (
  init: import('typescript').Expression,
  checker: import('typescript').TypeChecker,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  const brand = requestBrand(checker.getTypeAtLocation(init), ts);
  if (!brand) return { kind: 'none' };
  const target = checker.getTypeOfSymbol(brand);
  if (!target.isStringLiteral() || (target.value !== 'form' && target.value !== 'json')) {
    return { kind: 'unresolved', reason: 'target' };
  }

  const arg = directRequestArgument(init, brand, checker, ts);
  if (!arg) return { kind: 'unresolved', reason: 'schema' };
  const source = getValueReference(unwrap(arg, ts), checker, ts);
  return source.isOk()
    ? { kind: 'named', source: source.value, target: target.value }
    : { kind: 'unresolved', reason: 'schema' };
};

export const analyzeParamFromPosition = (
  program: TSProgram,
  ts: TypeScriptModule,
  pos: Position,
): RequestSchemaRef => {
  const sourceFile = program.getSourceFile(pos.sourceFile);
  if (!sourceFile) return { kind: 'none' };
  const offset = ts.getPositionOfLineAndCharacter(sourceFile, pos.line - 1, pos.column - 1);
  const param = findParameterAtPosition(sourceFile, offset, ts);
  if (!param?.initializer) return { kind: 'none' };
  return analyzeInitializer(unwrap(param.initializer, ts), program.getTypeChecker(), ts);
};
