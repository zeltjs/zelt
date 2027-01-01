import { basename, dirname, join, resolve } from 'node:path';
import { getInternalClassMetadata } from '../runtime/index';
import { resolveClassDeclaration } from './class-declaration.lib';
import { getClassImport } from './class-source.lib';
import type { SourceContext } from './inspect.types';
import type { CachedProgram } from './program-cache.lib';

export const getExportedType = (
  { program, ts, checker }: CachedProgram,
  specifier: string,
  name: string,
  containingFile?: string,
) => {
  const containing = containingFile ?? resolve(program.getCurrentDirectory(), 'index.ts');
  const resolveSource = (mode: import('typescript').ResolutionMode) => {
    const file = ts.resolveModuleName(
      specifier,
      containing,
      program.getCompilerOptions(),
      ts.sys,
      undefined,
      undefined,
      mode,
    ).resolvedModule;
    return file && program.getSourceFile(file.resolvedFileName);
  };
  const source = resolveSource(ts.ModuleKind.ESNext) ?? resolveSource(undefined);
  const mod = source && checker.getSymbolAtLocation(source);
  const member = mod && checker.getExportsOfModule(mod).find((item) => item.name === name);
  if (!member) return undefined;
  const target = member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member;
  return checker.getDeclaredTypeOfSymbol(target);
};

const resolveFileRelativeType = (cached: CachedProgram, filePath: string, exportName: string) =>
  getExportedType(
    cached,
    `./${basename(filePath)}`,
    exportName,
    join(dirname(filePath), '__zelt_type_probe__.ts'),
  );

export const getClassInstanceType = async (
  cls: new (...args: never[]) => object,
  cached: CachedProgram,
  context: SourceContext = {},
) => {
  const declaration = resolveClassDeclaration(cls, getInternalClassMetadata(cls)?.trace, cached);
  if (declaration.isOk()) return cached.checker.getTypeAtLocation(declaration.value.node);
  const source = await getClassImport(cls, {
    applicationRoot: cached.program.getCurrentDirectory(),
    ...context,
  });
  if (source.isErr()) return undefined;
  const { specifier, filePath, exportName } = source.value;
  if (!specifier) return getExportedType(cached, filePath, exportName);
  return (
    getExportedType(cached, specifier, exportName) ??
    getExportedType(cached, specifier, exportName, filePath) ??
    resolveFileRelativeType(cached, filePath, exportName)
  );
};
