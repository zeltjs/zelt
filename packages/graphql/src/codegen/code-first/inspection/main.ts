import { resolve } from 'node:path';
import type { ClassMetadata } from '@zeltjs/decorator-metadata/inspect';
import { getOrCreateProgram, getTypeMetadata } from '@zeltjs/decorator-metadata/inspect';
import type { GraphqlResolverClass } from '../../../authoring/graphql.decorator';
import { hasGraphqlArgsCall } from '../arguments/main';
import type { ModelResolverInput } from '../model/resolver.types';
import type { GenerateSdlOptions } from '../options.types';
import { getMethodTypeNames } from './method.lib';
import type { MethodTypeNames } from './method.types';

type TS = typeof import('typescript');
type TSClassDeclaration = import('typescript').ClassDeclaration;
type TSMethodDeclaration = import('typescript').MethodDeclaration;
type TSTypeChecker = import('typescript').TypeChecker;

function toInspectableClass(cls: GraphqlResolverClass): new (...args: unknown[]) => object;
function toInspectableClass(cls: GraphqlResolverClass): unknown {
  return cls;
}

// Locate the class by the position decorator-metadata recorded for its `class` keyword: a file
// may declare several classes with the same name (factories, per-test classes).
const findClassDeclaration = (
  sourceFile: import('typescript').SourceFile,
  position: { readonly line: number; readonly column: number },
  ts: TS,
): TSClassDeclaration | undefined => {
  const offset = ts.getPositionOfLineAndCharacter(
    sourceFile,
    position.line - 1,
    position.column - 1,
  );
  const visit = (node: import('typescript').Node): TSClassDeclaration | undefined => {
    if (offset < node.getStart(sourceFile) || offset >= node.getEnd()) return undefined;
    const keyword = ts.isClassDeclaration(node)
      ? node.getChildren(sourceFile).find((child) => child.kind === ts.SyntaxKind.ClassKeyword)
      : undefined;
    if (ts.isClassDeclaration(node) && keyword?.getStart(sourceFile) === offset) return node;
    return ts.forEachChild(node, visit);
  };
  return visit(sourceFile);
};

type ResolverClassNode = {
  readonly classNode: TSClassDeclaration;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

type ResolverProgram = {
  readonly program: import('typescript').Program;
  readonly checker: TSTypeChecker;
  readonly ts: TS;
};

// One generation reads every resolver through one Program: model types are compared by identity,
// and a cache cleared by a concurrent generation must not split them across Programs.
/** @throws {Error | UnsupportedTypeScriptVersionError} */
const loadResolverProgram = async (options: GenerateSdlOptions): Promise<ResolverProgram> => {
  const programResult = await getOrCreateProgram(resolve(options.tsconfig ?? 'tsconfig.json'));
  if (programResult.isErr()) {
    throw new Error(`Failed to load TypeScript program: ${programResult.error.message}`);
  }
  return programResult.value;
};

const findResolverClassNode = (
  metadata: ClassMetadata,
  { checker, program, ts }: ResolverProgram,
): ResolverClassNode | undefined => {
  if (!metadata.pos) return undefined;
  const sourceFile = program.getSourceFile(metadata.pos.sourceFile);
  if (!sourceFile) return undefined;

  const classNode = findClassDeclaration(sourceFile, metadata.pos, ts);
  return classNode ? { classNode, checker, ts } : undefined;
};

const buildInspectOptions = (
  options: GenerateSdlOptions,
): Parameters<typeof getTypeMetadata>[1] => ({
  ...(options.tsconfig ? { tsconfig: options.tsconfig } : {}),
  expandStrategy: 'always',
});

/** @throws {Error | UnsupportedTypeScriptVersionError} */
const inspectResolver = async (
  resolver: GraphqlResolverClass,
  program: ResolverProgram,
  options: GenerateSdlOptions,
) => {
  const result = await getTypeMetadata(toInspectableClass(resolver), buildInspectOptions(options));
  if (result.isErr()) {
    throw new Error(`Failed to inspect GraphQL resolver ${resolver.name}: ${result.error.message}`);
  }
  const found = findResolverClassNode(result.value, program);
  if (!found) throw new Error(`Cannot inspect GraphQL resolver ${resolver.name}`);
  return {
    resolver: resolver.name,
    metadata: result.value,
    ...found,
    hasArgs: (method: TSMethodDeclaration) =>
      hasGraphqlArgsCall(method, method.getSourceFile(), found.ts),
  };
};

/** @throws {Error | UnsupportedTypeScriptVersionError} */
export const inspectResolvers = async (
  resolvers: readonly GraphqlResolverClass[],
  options: GenerateSdlOptions,
): Promise<readonly ModelResolverInput[]> => {
  const program = await loadResolverProgram(options);
  return Promise.all(resolvers.map((resolver) => inspectResolver(resolver, program, options)));
};
/** @throws {Error} */
export const readMethodTypes = (
  input: ModelResolverInput,
  models: ReadonlySet<string> | undefined,
) => {
  const result = new Map<string, MethodTypeNames>();
  for (const method of input.metadata.methods) {
    if (typeof method.name !== 'string' || !method.props.length) continue;
    const names = getMethodTypeNames(
      input.classNode,
      method.name,
      input.checker,
      input.ts,
      models?.has(method.name) ?? false,
    );
    if (names) result.set(method.name, names);
  }
  return result;
};
