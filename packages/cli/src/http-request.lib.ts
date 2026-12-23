import type { Position } from '@zeltjs/decorator-metadata/inspect';
import { resolveImportRef } from '@zeltjs/decorator-metadata/inspect';
import type { Expression } from 'typescript';

type TypeScriptModule = typeof import('typescript');
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSParameterDeclaration = import('typescript').ParameterDeclaration;
type TSCallExpression = import('typescript').CallExpression;

export type HttpRequestSchema = {
  readonly expression: Expression;
  readonly target: 'json' | 'form';
};
type ValidationTarget = HttpRequestSchema['target'];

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

const extractTargetFromObjectLiteral = (
  arg: import('typescript').ObjectLiteralExpression,
  ts: TypeScriptModule,
): ValidationTarget => {
  for (const prop of arg.properties) {
    if (
      ts.isPropertyAssignment(prop) &&
      ts.isIdentifier(prop.name) &&
      prop.name.text === 'target' &&
      ts.isStringLiteral(prop.initializer)
    ) {
      return prop.initializer.text === 'form' ? 'form' : 'json';
    }
  }
  return 'json';
};

const extractTarget = (expr: TSCallExpression, ts: TypeScriptModule): ValidationTarget => {
  const arg = expr.arguments[1];
  if (!arg) return 'json';
  const options = unwrap(ts, arg);
  if (ts.isObjectLiteralExpression(options)) return extractTargetFromObjectLiteral(options, ts);
  return 'json';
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
  return arg ? { expression: unwrap(ts, arg), target: extractTarget(call, ts) } : undefined;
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
