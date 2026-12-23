import type { Position } from '@zeltjs/decorator-metadata/inspect';
import { resolveImportRef } from '@zeltjs/decorator-metadata/inspect';
import type { Expression, Type } from 'typescript';

type TypeScriptModule = typeof import('typescript');
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;

export type HttpRequestSchema = {
  readonly expression: Expression;
  readonly optionsType: Type | undefined;
};

const findParameterAtPosition = (
  sourceFile: TSSourceFile,
  offset: number,
  ts: TypeScriptModule,
): TSParameterDeclaration | undefined => {
  const visit = (node: import('typescript').Node): TSParameterDeclaration | undefined => {
    if (offset < node.pos || offset >= node.end) return undefined;
    if (ts.isParameter(node) && node.getStart() === offset) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sourceFile);
};

const unwrap = (ts: TypeScriptModule, expr: Expression): Expression =>
  ts.isParenthesizedExpression(expr) ? unwrap(ts, expr.expression) : expr;

const inspectRequestSchema = (program: TSProgram, ts: TypeScriptModule, pos: Position) => {
  const sourceFile = program.getSourceFile(pos.sourceFile);
  if (!sourceFile) return undefined;
  const offset = ts.getPositionOfLineAndCharacter(sourceFile, pos.line - 1, pos.column - 1);
  const init = findParameterAtPosition(sourceFile, offset, ts)?.initializer;
  return init && inspectInitializer(program, ts, init);
};

const inspectInitializer = (program: TSProgram, ts: TypeScriptModule, init: Expression) => {
  const call = unwrap(ts, init);
  if (!ts.isCallExpression(call)) return undefined;
  const ref = resolveImportRef({ ts, program }, unwrap(ts, call.expression));
  if (ref?.specifier !== '@zeltjs/core' || ref.exportName !== 'request') return undefined;
  const arg = call.arguments[0];
  if (!arg) return undefined;
  const options = call.arguments[1];
  return {
    expression: unwrap(ts, arg),
    optionsType: options && program.getTypeChecker().getTypeAtLocation(options),
  };
};

export const inspectRequestSchemas = (
  program: TSProgram,
  ts: TypeScriptModule,
  params: readonly { readonly pos: Position | undefined }[],
): readonly HttpRequestSchema[] =>
  params.flatMap(({ pos }) => {
    const request = pos && inspectRequestSchema(program, ts, pos);
    return request ? [request] : [];
  });
