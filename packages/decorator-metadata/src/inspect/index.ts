export { getClassMetadata } from '../runtime/index';
export { getClassDeclarationPosition } from './class-declaration.lib';
export {
  getClassSource,
  normalizePackageName,
  packageFromPath,
  resolveClassSource,
} from './class-source.lib';
export type { DecoratorApplicationTarget } from './get-decorator-application-position.lib';
export { getDecoratorApplicationPosition } from './get-decorator-application-position.lib';
export { getDependencies, getDependenciesFromSource } from './get-dependencies.lib';
export { getDependencySources } from './get-dependency-sources.lib';
export { getLinkedTypeMetadata } from './get-linked-type-metadata.lib';
export { getTypeMetadata } from './get-type-metadata.lib';
export type {
  ClassMetadata,
  ClassSource,
  DependencyInfo,
  DependencySource,
  ExpandStrategy,
  GetDependenciesOptions,
  InspectError,
  InspectErrorCode,
  InspectOptions,
  LinkedClassMetadata,
  LinkedMethodInfo,
  LinkedPropertyInfo,
  LinkedTypeInfo,
  MethodInfo,
  OpaqueTypeInfo,
  OpaqueTypeReader,
  ParamInfo,
  PropertyInfo,
  SourceContext,
  TypeArgument,
  TypedPropertyInfo,
  TypeInfo,
  TypeName,
} from './inspect.types';
export type { Position, ResolvePositionOptions } from './position.lib';
export { resolveDefinitionPosition, resolvePosition } from './position.lib';
export type { CachedProgram, ProgramCacheError } from './program-cache.lib';
export { clearProgramCache, getOrCreateProgram } from './program-cache.lib';
export type { GetSourcePositionOptions } from './source-position.lib';
export { getSourcePosition } from './source-position.lib';
