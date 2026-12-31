import { resolve } from 'node:path';
import { getInternalClassMetadata } from '../runtime/index';
import { resolveClassDeclaration } from './class-declaration.lib';
import { packageFromPath } from './class-source.lib';
import { resolveDefinitionPosition } from './position.lib';
import type { CachedProgram } from './program-cache.lib';

export const getExportedType = (
  { program, ts, checker }: CachedProgram,
  specifier: string,
  name: string,
) => {
  const containing = resolve(program.getCurrentDirectory(), 'index.ts');
  const file = ts.resolveModuleName(
    specifier,
    containing,
    program.getCompilerOptions(),
    ts.sys,
  ).resolvedModule;
  const source = file && program.getSourceFile(file.resolvedFileName);
  const mod = source && checker.getSymbolAtLocation(source);
  const member = mod && checker.getExportsOfModule(mod).find((item) => item.name === name);
  if (!member) return undefined;
  const target = member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member;
  return checker.getDeclaredTypeOfSymbol(target);
};

export const getClassInstanceType = (cls: { readonly name: string }, cached: CachedProgram) => {
  const trace = getInternalClassMetadata(cls)?.trace;
  const declaration = resolveClassDeclaration(cls, trace, cached);
  if (declaration.isOk()) return cached.checker.getTypeAtLocation(declaration.value.node);
  // Published decorators point into JavaScript or a source map, while the program reads declarations.
  const pos = resolveDefinitionPosition(trace);
  const pkg =
    pos &&
    packageFromPath(pos.sourceFile, { applicationRoot: cached.program.getCurrentDirectory() });
  return pkg && getExportedType(cached, pkg.name, cls.name);
};
