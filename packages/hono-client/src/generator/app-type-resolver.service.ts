import { resolve } from 'node:path';

import { Injectable } from '@zeltjs/core';
import {
  assertPortableImportsInNode,
  mergeAllowedExternalPackages,
} from './portable-import-policy.lib';
import { expandPortableTypeNode } from './portable-type-expander.lib';

type TypeScriptModule = typeof import('typescript');
type TSCompilerOptions = Parameters<TypeScriptModule['createCompilerHost']>[0];
type TSDiagnostic = import('typescript').Diagnostic;
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSourceFile = import('typescript').SourceFile;
type TSTypeAliasDeclaration = import('typescript').TypeAliasDeclaration;
type TSTypeNode = import('typescript').TypeNode;

export type ResolveError =
  | { kind: 'type_not_found'; readonly typeName: string }
  | { kind: 'program_creation_failed'; readonly message: string }
  | { kind: 'type_resolution_failed'; readonly message: string }
  | { kind: 'local_reference_leaked'; readonly reference: string }
  | { kind: 'external_reference_leaked'; readonly reference: string };

type ResolveResult<T> =
  | { ok: true; readonly value: T }
  | { ok: false; readonly error: ResolveError };

type CreateVirtualProgramResult = {
  readonly program: TSProgram;
  readonly checker: import('typescript').TypeChecker;
  readonly sourceFile: TSSourceFile;
  readonly anchorNode: TSNode;
};

export type ResolveAppTypeResult = {
  readonly portableOutput: string;
};

type ResolvedHonoArguments = {
  readonly envType: import('typescript').Type;
  readonly schemaType: import('typescript').Type;
  readonly basePathType: import('typescript').Type;
};

type TypeWithArguments = import('typescript').Type & {
  readonly typeArguments?: readonly import('typescript').Type[];
};

@Injectable()
export class AppTypeResolverService {
  private readonly anchorSource = 'export type __PortableAnchor = unknown;\n';
  resolve(
    sourceText: string,
    compilerOptions: TSCompilerOptions,
    originalFileNames: readonly string[],
    ts: TypeScriptModule,
    projectRoot: string,
    virtualDir: string,
    allowExternalImports?: readonly string[],
  ): ResolveResult<ResolveAppTypeResult> {
    try {
      return this.resolveUnsafe(
        sourceText,
        compilerOptions,
        originalFileNames,
        ts,
        projectRoot,
        virtualDir,
        mergeAllowedExternalPackages(allowExternalImports),
      );
    } catch (error) {
      return this.typeResolutionError(this.errorMessage(error));
    }
  }

  private resolveUnsafe(
    sourceText: string,
    compilerOptions: TSCompilerOptions,
    originalFileNames: readonly string[],
    ts: TypeScriptModule,
    projectRoot: string,
    virtualDir: string,
    allowedPackages: readonly string[],
  ): ResolveResult<ResolveAppTypeResult> {
    const virtualFileName = resolve(virtualDir, '__portable_resolve.ts');
    const anchorFileName = resolve(virtualDir, '__portable_anchor.ts');

    const programResult = this.createVirtualProgram(
      virtualFileName,
      sourceText,
      anchorFileName,
      originalFileNames,
      compilerOptions,
      ts,
    );
    if (!programResult.ok) return programResult;

    return this.resolveFromProgram(programResult.value, ts, projectRoot, allowedPackages);
  }

  private resolveFromProgram(
    context: CreateVirtualProgramResult,
    ts: TypeScriptModule,
    projectRoot: string,
    allowedPackages: readonly string[],
  ): ResolveResult<ResolveAppTypeResult> {
    const aliasResult = this.findAppTypeAlias(context.sourceFile, ts);
    if (!aliasResult.ok) return aliasResult;

    const typeResult = this.resolveHonoArguments(context.checker, aliasResult.value);
    if (!typeResult.ok) return typeResult;

    const appTypeNodeResult = this.buildPortableAppTypeDeclaration(
      context,
      typeResult.value,
      ts,
      allowedPackages,
    );
    if (!appTypeNodeResult.ok) return appTypeNodeResult;

    const safetyCheck = assertPortableImportsInNode(
      appTypeNodeResult.value,
      projectRoot,
      ts,
      allowedPackages,
    );
    if (!safetyCheck.ok) return safetyCheck;

    const output = this.printPortableOutput(appTypeNodeResult.value, ts);
    return { ok: true, value: { portableOutput: output } };
  }

  private buildPortableAppTypeDeclaration(
    context: CreateVirtualProgramResult,
    types: ResolvedHonoArguments,
    ts: TypeScriptModule,
    allowedPackages: readonly string[],
  ): ResolveResult<TSTypeAliasDeclaration> {
    const expand = (type: import('typescript').Type): ResolveResult<TSTypeNode> => {
      const result = expandPortableTypeNode(type, {
        checker: context.checker,
        program: context.program,
        anchorNode: context.anchorNode,
        ts,
        allowedPackages,
      });
      return result.ok ? result : this.typeResolutionError(result.message);
    };

    const envNode = expand(types.envType);
    if (!envNode.ok) return envNode;
    const schemaNode = expand(types.schemaType);
    if (!schemaNode.ok) return schemaNode;
    const basePathNode = expand(types.basePathType);
    if (!basePathNode.ok) return basePathNode;

    const honoImport = ts.factory.createImportTypeNode(
      ts.factory.createLiteralTypeNode(ts.factory.createStringLiteral('hono', true)),
      undefined,
      ts.factory.createIdentifier('Hono'),
      [envNode.value, schemaNode.value, basePathNode.value],
    );
    const declaration = ts.factory.createTypeAliasDeclaration(
      [ts.factory.createModifier(ts.SyntaxKind.ExportKeyword)],
      ts.factory.createIdentifier('AppType'),
      undefined,
      honoImport,
    );
    return { ok: true, value: declaration };
  }

  private printPortableOutput(declaration: TSTypeAliasDeclaration, ts: TypeScriptModule): string {
    const sf = ts.createSourceFile(
      '__portable_output.ts',
      '',
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.TS,
    );
    const printed = ts
      .createPrinter({ newLine: ts.NewLineKind.LineFeed })
      .printNode(ts.EmitHint.Unspecified, declaration, sf);
    return ['// THIS FILE IS GENERATED. DO NOT EDIT.', '', printed, ''].join('\n');
  }

  private createVirtualCompilerHost(
    virtualFiles: ReadonlyMap<string, string>,
    compilerOptions: TSCompilerOptions,
    ts: TypeScriptModule,
  ): import('typescript').CompilerHost {
    const baseHost = ts.createCompilerHost(compilerOptions);
    const sourceFiles = new Map<string, TSSourceFile>();
    for (const [name, content] of virtualFiles) {
      sourceFiles.set(name, ts.createSourceFile(name, content, ts.ScriptTarget.Latest, true));
    }

    return {
      ...baseHost,
      getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
        return (
          sourceFiles.get(fileName) ??
          baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile)
        );
      },
      fileExists(fileName) {
        return virtualFiles.has(fileName) || baseHost.fileExists(fileName);
      },
      readFile(fileName) {
        return virtualFiles.get(fileName) ?? baseHost.readFile(fileName);
      },
    };
  }

  private portableCompilerOptions(compilerOptions: TSCompilerOptions): TSCompilerOptions {
    const opts = { ...compilerOptions };
    delete opts.rootDir;
    delete opts.composite;
    delete opts.declaration;
    delete opts.declarationMap;
    delete opts.tsBuildInfoFile;
    return opts;
  }

  private createVirtualProgram(
    virtualFileName: string,
    virtualContent: string,
    anchorFileName: string,
    originalFileNames: readonly string[],
    compilerOptions: TSCompilerOptions,
    ts: TypeScriptModule,
  ): ResolveResult<CreateVirtualProgramResult> {
    const virtualFiles = new Map<string, string>([
      [virtualFileName, virtualContent],
      [anchorFileName, this.anchorSource],
    ]);
    const program = ts.createProgram({
      rootNames: [...new Set([...originalFileNames, virtualFileName, anchorFileName])],
      options: this.portableCompilerOptions(compilerOptions),
      host: this.createVirtualCompilerHost(virtualFiles, compilerOptions, ts),
    });

    const sf = program.getSourceFile(virtualFileName);
    const anchorSf = program.getSourceFile(anchorFileName);
    const anchorNode = anchorSf?.statements[0];
    if (!sf || !anchorNode) {
      return this.programCreationError(`Failed to load virtual source file: ${virtualFileName}`);
    }

    const diagnosticsResult = this.assertNoVirtualSourceDiagnostics(program, sf, ts);
    if (!diagnosticsResult.ok) return diagnosticsResult;

    return {
      ok: true,
      value: { program, checker: program.getTypeChecker(), sourceFile: sf, anchorNode },
    };
  }

  private assertNoVirtualSourceDiagnostics(
    program: TSProgram,
    sourceFile: TSSourceFile,
    ts: TypeScriptModule,
  ): ResolveResult<void> {
    const diagnostics = [
      ...program.getSyntacticDiagnostics(sourceFile),
      ...program.getSemanticDiagnostics(sourceFile),
    ];
    if (diagnostics.length === 0) return { ok: true, value: undefined };
    return this.typeResolutionError(this.formatDiagnostics(diagnostics, ts));
  }

  private formatDiagnostics(diagnostics: readonly TSDiagnostic[], ts: TypeScriptModule): string {
    return diagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      .join('\n');
  }

  private findAppTypeAlias(
    sourceFile: TSSourceFile,
    ts: TypeScriptModule,
  ): ResolveResult<TSTypeAliasDeclaration> {
    let appTypeAlias: TSTypeAliasDeclaration | undefined;
    ts.forEachChild(sourceFile, (node) => {
      if (ts.isTypeAliasDeclaration(node) && node.name.text === 'AppType') {
        appTypeAlias = node;
      }
    });
    if (appTypeAlias) return { ok: true, value: appTypeAlias };
    return { ok: false, error: { kind: 'type_not_found', typeName: 'AppType' } };
  }

  private resolveHonoArguments(
    checker: import('typescript').TypeChecker,
    appTypeAlias: TSTypeAliasDeclaration,
  ): ResolveResult<ResolvedHonoArguments> {
    const appTypeSymbol = checker.getSymbolAtLocation(appTypeAlias.name);
    if (!appTypeSymbol) return this.typeResolutionError('AppType symbol was not resolved');

    const appTypeWithArguments: TypeWithArguments = checker.getDeclaredTypeOfSymbol(appTypeSymbol);
    const typeArguments = appTypeWithArguments.typeArguments;
    if (typeArguments?.length !== 3) return this.honoResolutionError();

    const [envType, schemaType, basePathType] = typeArguments;
    if (!envType || !schemaType || !basePathType) return this.honoResolutionError();

    return { ok: true, value: { envType, schemaType, basePathType } };
  }

  private honoResolutionError(): ResolveResult<never> {
    return this.typeResolutionError('AppType was not resolved to Hono<Env, Schema, BasePath>');
  }

  private typeResolutionError(message: string): ResolveResult<never> {
    return { ok: false, error: { kind: 'type_resolution_failed', message } };
  }

  private programCreationError(message: string): ResolveResult<never> {
    return { ok: false, error: { kind: 'program_creation_failed', message } };
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    return String(error);
  }
}
