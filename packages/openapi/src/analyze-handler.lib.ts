import { dirname, resolve } from 'node:path';
import type { HttpRequestSchema } from '@zeltjs/cli';
import { inspectRequestSchemas } from '@zeltjs/cli';
import type { Position } from '@zeltjs/decorator-metadata/inspect';
import { resolveImportRef } from '@zeltjs/decorator-metadata/inspect';

type TypeScriptModule = typeof import('typescript');
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;

export type ValidationTarget = HttpRequestSchema['target'];

export type RequestSchemaRef =
  | {
      kind: 'valibot-named';
      readonly modulePath: string;
      readonly exportName: string;
      readonly target: ValidationTarget;
    }
  | { kind: 'none' };

const resolveRelativeModuleSpecifier = (sourceFile: TSSourceFile, specifier: string): string => {
  if (!specifier.startsWith('.')) return specifier;
  const baseDir = dirname(sourceFile.fileName);
  const resolved = resolve(baseDir, specifier);
  return resolved.endsWith('.ts') || resolved.endsWith('.js') ? resolved : `${resolved}.ts`;
};

export const resolveRequestSchemaRef = (
  program: TSProgram,
  ts: TypeScriptModule,
  params: readonly { readonly pos: Position | undefined }[],
): RequestSchemaRef => {
  for (const request of inspectRequestSchemas(program, ts, params)) {
    const ref = resolveSchemaImport(request, program, ts);
    if (ref.kind !== 'none') return ref;
  }
  return { kind: 'none' };
};

const resolveSchemaImport = (
  request: HttpRequestSchema,
  program: TSProgram,
  ts: TypeScriptModule,
): RequestSchemaRef => {
  if (!ts.isIdentifier(request.expression)) return { kind: 'none' };
  const { expression, target } = request;
  const sourceFile = expression.getSourceFile();
  const localName = expression.text;
  const imported = resolveImportRef({ ts, program }, expression);
  if (imported) {
    return {
      kind: 'valibot-named',
      modulePath: resolveRelativeModuleSpecifier(sourceFile, imported.specifier),
      exportName: imported.exportName,
      target,
    };
  }
  const declaration = program.getTypeChecker().getSymbolAtLocation(expression)?.valueDeclaration;
  if (
    declaration &&
    ts.isVariableDeclaration(declaration) &&
    ts.isSourceFile(declaration.parent.parent.parent)
  ) {
    return {
      kind: 'valibot-named',
      modulePath: sourceFile.fileName,
      exportName: localName,
      target,
    };
  }
  return { kind: 'none' };
};
