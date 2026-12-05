import { createTypeExtractor } from '@zeltjs/decorator-metadata/inspect';
import type { ClassDeclaration, MethodDeclaration, Type, UnionType } from 'typescript';
import type { GqlSchemaResolver } from './analyze-gql-args.lib';
import { arrayElement } from './graphql-model-checker.lib';
import type { Result } from './graphql-model-read.lib';
import { ok, rejected } from './graphql-model-read.lib';
import { loadGraphqlScalar, readScalarRef } from './graphql-output-scalar.lib';
import type { Annotation, OutputChecker } from './graphql-output-scope.lib';
import {
  concreteAnnotationType,
  isLibraryReference,
  isScalarMarker,
  propertyScope,
  readAnnotation,
  readReference,
  resolveParameter,
  scopeOfOwner,
} from './graphql-output-scope.lib';
import type {
  GraphqlNamedUnionMember,
  GraphqlOutputTypeInfo,
  GraphqlScalarRef,
  GraphqlScalarTypeInfo,
} from './type-to-graphql.lib';

type TSSymbol = import('typescript').Symbol;

type ScalarOptions = {
  readonly scalarResolver?: GqlSchemaResolver;
  readonly schemaResolver?: GqlSchemaResolver;
};

type Context = OutputChecker & {
  readonly extract: ReturnType<typeof createTypeExtractor>['extractType'];
};

const isNullish = (type: Type, { ts }: OutputChecker): boolean =>
  (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0;

const memberTypes = (type: Type): readonly Type[] => (type.isUnion() ? type.types : [type]);

type OutputRead<T> = Generator<GraphqlScalarRef, Result<T>, Result<GraphqlScalarTypeInfo>>;

const referenceArguments = (type: Type, { ts, checker }: OutputChecker): readonly unknown[] => {
  if (type.aliasTypeArguments) return type.aliasTypeArguments;
  // The compiler's Reference flag guarantees getTypeArguments can read this TypeReference.
  const flags: unknown = Reflect.get(type, 'objectFlags');
  if (typeof flags !== 'number' || (flags & ts.ObjectFlags.Reference) === 0) return [];
  const argumentsOfType: unknown = Reflect.apply(checker.getTypeArguments, checker, [type]);
  return Array.isArray(argumentsOfType) ? argumentsOfType : [];
};

const firstBoundArgument = (marker: NamedReference, ctx: Context): Annotation | undefined => {
  const parameter = marker.declaration.typeParameters?.[0];
  const symbol = parameter && ctx.checker.getSymbolAtLocation(parameter.name);
  return symbol && marker.scope.get(symbol);
};

const scalarAnnotation = (a: Annotation, ctx: Context): Result<Annotation | undefined> => {
  const marker = readReference(a, ctx);
  if (
    !marker ||
    !ctx.ts.isTypeAliasDeclaration(marker.declaration) ||
    !isScalarMarker(marker.declaration, ctx)
  )
    return ok(undefined);
  const arg = firstBoundArgument(marker, ctx);
  return arg
    ? ok(resolveParameter(arg, ctx))
    : rejected(`GraphQL scalar requires a codec: ${a.node.getText()}`);
};

const scalarAt = function* (
  a: Annotation,
  ctx: Context,
): OutputRead<GraphqlScalarTypeInfo | undefined> {
  const argument = scalarAnnotation(a, ctx);
  if (argument.kind !== 'ok') return argument;
  if (!argument.value) return ok(undefined);
  const ref = readScalarRef(argument.value.node, ctx.ts);
  return ref
    ? yield ref
    : rejected(`GraphQL scalar must reference an exported codec: ${a.node.getText()}`);
};

type Identity = string | number | readonly Identity[];
type Name = { readonly name: string; readonly identity: Identity };
type NamedReference = NonNullable<ReturnType<typeof readReference>>;

const referenceName = function* (
  identifier: string,
  ref: NamedReference,
  ctx: Context,
  depth: number,
): OutputRead<Name> {
  const parts: Name[] = [];
  for (const parameter of ref.declaration.typeParameters ?? []) {
    const symbol = ctx.checker.getSymbolAtLocation(parameter.name);
    const argument = symbol && ref.scope.get(symbol);
    if (!argument)
      return rejected(`GraphQL cannot name unresolved type parameter ${parameter.name.text}`);
    const part = yield* nameAt(argument, ctx, depth + 1);
    if (part.kind !== 'ok') return part;
    parts.push(part.value);
  }
  return ok({
    name: [...parts.map((part) => part.name), identifier].join('_'),
    identity: [
      ref.declaration.getSourceFile().fileName,
      ref.declaration.pos,
      ...parts.map((part) => part.identity),
    ],
  });
};

const leafName = (a: Annotation, ctx: Context): Result<Name> => {
  const type = concreteAnnotationType(a, ctx);
  if (!type) return rejected(`GraphQL cannot name unresolved type argument ${a.node.getText()}`);
  if (type.isLiteral())
    return ok({ name: String(type.value), identity: [type.flags, JSON.stringify(type.value)] });
  const name = type.flags & ctx.ts.TypeFlags.Number ? 'Float' : a.node.getText();
  return ok({ name, identity: name });
};

const nameAt = function* (annotation: Annotation, ctx: Context, depth = 0): OutputRead<Name> {
  if (depth > 24)
    return rejected(`GraphQL output name expands recursively: ${annotation.node.getText()}`);
  const a = resolveParameter(annotation, ctx);
  const { shape } = readAnnotation(a, ctx);
  const scalar = yield* scalarAt(shape, ctx);
  if (scalar.kind !== 'ok') return scalar;
  if (scalar.value)
    return ok({
      name: scalar.value.name,
      identity: [scalar.value.ref.modulePath, scalar.value.ref.exportName],
    });
  return yield* nameNonScalar(a, ctx, depth);
};

const referenceIdentifier = (a: Annotation, ctx: Context): string | undefined => {
  if (!ctx.ts.isTypeReferenceNode(a.node)) return undefined;
  const name = a.node.typeName;
  return ctx.ts.isIdentifier(name) ? name.text : name.right.text;
};

const nameNonScalar = function* (a: Annotation, ctx: Context, depth: number): OutputRead<Name> {
  const element = elementAnnotation(a, ctx);
  if (element) {
    const item = yield* nameAt(element, ctx, depth + 1);
    return item.kind === 'ok'
      ? ok({ name: `${item.value.name}List`, identity: ['list', item.value.identity] })
      : item;
  }
  const ref = readReference(a, ctx);
  const identifier = referenceIdentifier(a, ctx);
  return ref && identifier ? yield* referenceName(identifier, ref, ctx, depth) : leafName(a, ctx);
};

const propertyTypeNode = (property: TSSymbol, { ts }: OutputChecker) => {
  const decl = property.valueDeclaration ?? property.declarations?.[0];
  return decl && (ts.isPropertySignature(decl) || ts.isPropertyDeclaration(decl))
    ? decl
    : undefined;
};

const annotationForProperty = (
  property: TSSymbol,
  annotation: Annotation,
  ctx: Context,
): Annotation | undefined => {
  const decl = propertyTypeNode(property, ctx);
  return decl?.type && { node: decl.type, scope: propertyScope(annotation, decl.parent, ctx) };
};

const matchesDeclaration = (type: Type, item: Annotation, ctx: Context): boolean => {
  const ref = readReference(item, ctx);
  if (!ref || (type.aliasSymbol ?? type.getSymbol()) !== ref.symbol) return false;
  const args = referenceArguments(type, ctx);
  const params = ref.declaration.typeParameters ?? [];
  return (
    args.length === params.length &&
    params.every((param, index) => {
      const key = ctx.checker.getSymbolAtLocation(param.name);
      const a = key && ref.scope.get(key);
      if (!a) return false;
      const concrete =
        concreteAnnotationType(a, ctx) ?? concreteAnnotationType(readAnnotation(a, ctx).shape, ctx);
      return concrete === args[index] && concrete !== undefined;
    })
  );
};

const propertyWitness = (property: TSSymbol, shape: Annotation, ctx: Context): Type | undefined => {
  const decl = propertyTypeNode(property, ctx);
  return decl?.parent === shape.node && decl.type
    ? concreteAnnotationType({ node: decl.type, scope: shape.scope }, ctx)
    : undefined;
};

// A literal is evidence only if it comes from the candidate’s own property declaration.
const matchesLiteralProperties = (type: Type, shape: Annotation, ctx: Context): boolean => {
  let found = false;
  for (const property of type.getProperties()) {
    const literal = propertyWitness(property, shape, ctx);
    if (!literal?.isLiteral()) continue;
    if (literal !== ctx.checker.getTypeOfSymbol(property)) return false;
    found = true;
  }
  return found;
};

const matchesScopedReference = (type: Type, annotation: Annotation, ctx: Context): boolean => {
  const { shape, references } = readAnnotation(annotation, ctx);
  return [...references, shape].some((item) => matchesDeclaration(type, item, ctx));
};

const matchesScopedProperties = (type: Type, annotation: Annotation, ctx: Context): boolean =>
  matchesLiteralProperties(type, readAnnotation(annotation, ctx).shape, ctx);

const collectBranches = (
  annotation: Annotation,
  ctx: Context,
  depth = 0,
): Result<readonly Annotation[]> => {
  if (depth > 24)
    return rejected(`GraphQL output union expands recursively: ${annotation.node.getText()}`);
  const { shape } = readAnnotation(annotation, ctx);
  if (!ctx.ts.isUnionTypeNode(shape.node)) return ok([annotation]);
  const branches: Annotation[] = [];
  for (const node of shape.node.types) {
    const inner = collectBranches({ node, scope: shape.scope }, ctx, depth + 1);
    if (inner.kind !== 'ok') return inner;
    branches.push(...inner.value);
  }
  return ok(branches);
};

const promiseValue = (type: Type, ctx: Context): Type | undefined => {
  const symbol = type.getSymbol();
  if (symbol?.getName() !== 'Promise') return undefined;
  if (
    !symbol.declarations?.some((decl) =>
      ctx.program.isSourceFileDefaultLibrary(decl.getSourceFile()),
    )
  )
    return undefined;
  return ctx.checker.getAwaitedType(type);
};

const project = function* (
  type: Type,
  annotation: Annotation | undefined,
  depth: number,
  ctx: Context,
): OutputRead<GraphqlOutputTypeInfo> {
  if (!annotation) return ok(ctx.extract(type, depth));
  if (depth > 24)
    return rejected(`GraphQL output expands recursively: ${annotation.node.getText()}`);
  const awaited = promiseValue(type, ctx);
  if (awaited) return yield* project(awaited, promiseAnnotation(annotation, ctx), depth + 1, ctx);
  return yield* projectAnnotated(type, annotation, depth, ctx);
};

const projectAnnotated = function* (
  type: Type,
  annotation: Annotation,
  depth: number,
  ctx: Context,
): OutputRead<GraphqlOutputTypeInfo> {
  const { shape } = readAnnotation(annotation, ctx);
  const scalar = yield* scalarAt(shape, ctx);
  if (scalar.kind !== 'ok') return scalar;
  if (scalar.value)
    return ok(
      nullableOutput(
        scalar.value,
        memberTypes(type).some((member) => isNullish(member, ctx)),
      ),
    );
  return yield* projectShape(type, annotation, shape, depth, ctx);
};

const projectShape = function* (
  type: Type,
  annotation: Annotation,
  shape: Annotation,
  depth: number,
  ctx: Context,
): OutputRead<GraphqlOutputTypeInfo> {
  const members = memberTypes(type);
  const concrete = members.filter((member) => !isNullish(member, ctx));
  const [only] = concrete;
  if (only && concrete.length === 1 && members.length > 1) {
    const inner = yield* project(only, annotation, depth + 1, ctx);
    return inner.kind === 'ok' ? ok(nullableOutput(inner.value, true)) : inner;
  }
  if (ctx.ts.isUnionTypeNode(shape.node))
    return yield* projectWrittenUnion(type, annotation, ctx, depth);
  if (ctx.checker.isArrayType(type)) return yield* projectArray(type, shape, depth, ctx);
  return yield* projectObject(type, shape, depth, ctx);
};

const projectArray = function* (
  type: Type,
  shape: Annotation,
  depth: number,
  ctx: Context,
): OutputRead<GraphqlOutputTypeInfo> {
  const item = arrayElement(type, ctx);
  if (!item) return ok(ctx.extract(type, depth));
  const inner = yield* project(item, elementAnnotation(shape, ctx), depth + 1, ctx);
  return inner.kind === 'ok' ? ok({ kind: 'array', items: inner.value }) : inner;
};

const isObjectType = (type: Type, ctx: Context): boolean =>
  (type.flags & ctx.ts.TypeFlags.Object) !== 0 || type.isIntersection();

const projectObject = function* (
  type: Type,
  annotation: Annotation,
  depth: number,
  ctx: Context,
): OutputRead<GraphqlOutputTypeInfo> {
  if (!isObjectType(type, ctx)) return ok(ctx.extract(type, depth));
  const props = type.getProperties();
  if (!props.length) return ok(ctx.extract(type, depth));
  const properties = [];
  for (const property of props) {
    const inner = yield* project(
      ctx.checker.getTypeOfSymbol(property),
      annotationForProperty(property, annotation, ctx),
      depth + 1,
      ctx,
    );
    if (inner.kind !== 'ok') return inner;
    properties.push({
      name: property.getName(),
      type: inner.value,
      optional: (property.flags & ctx.ts.SymbolFlags.Optional) !== 0,
    });
  }
  return ok({ kind: 'object', properties });
};

const projectWrittenUnion = function* (
  type: Type,
  annotation: Annotation,
  ctx: Context,
  depth: number,
): OutputRead<GraphqlOutputTypeInfo> {
  if (type.isUnion()) return yield* projectUnion(type, annotation, ctx, depth);
  const branches = annotatedBranches(annotation, ctx);
  if (branches.kind !== 'ok') return branches;
  const matching = branches.value.filter(
    (branch) =>
      concreteAnnotationType(branch, ctx) === type ||
      matchesScopedReference(type, branch, ctx) ||
      matchesScopedProperties(type, branch, ctx),
  );
  const [branch] = matching;
  if (!branch) return ok(ctx.extract(type, depth));
  // Repeated syntax in the same union body and scope carries the same annotation.
  if (
    matching
      .slice(1)
      .some(
        (candidate) =>
          candidate.scope !== branch.scope ||
          candidate.node.parent !== branch.node.parent ||
          candidate.node.getText() !== branch.node.getText(),
      )
  )
    return rejected(`GraphQL cannot uniquely match union members in ${annotation.node.getText()}`);
  return yield* project(type, branch, depth + 1, ctx);
};

const nullableOutput = (type: GraphqlOutputTypeInfo, nullable: boolean): GraphqlOutputTypeInfo =>
  nullable ? { kind: 'union', types: [type, { kind: 'primitive', type: 'null' }] } : type;

const elementAnnotation = (shape: Annotation, ctx: Context): Annotation | undefined => {
  const { node, scope } = shape;
  if (ctx.ts.isArrayTypeNode(node)) return { node: node.elementType, scope };
  if (
    ctx.ts.isTypeReferenceNode(node) &&
    isLibraryReference(shape, ['Array', 'ReadonlyArray'], ctx)
  ) {
    const item = node.typeArguments?.[0];
    return item && { node: item, scope };
  }
  return undefined;
};

const annotatedBranches = (annotation: Annotation, ctx: Context): Result<readonly Annotation[]> => {
  const branches = collectBranches(annotation, ctx);
  return branches.kind === 'ok'
    ? ok(
        branches.value.filter((branch) => {
          const type = concreteAnnotationType(branch, ctx);
          return !type || !isNullish(type, ctx);
        }),
      )
    : branches;
};

const nonNullishSyntax = (shape: Annotation, ctx: Context) => {
  if (!ctx.ts.isUnionTypeNode(shape.node)) return [];
  return shape.node.types.filter((node) => {
    const type = concreteAnnotationType({ node, scope: shape.scope }, ctx);
    return !type || !isNullish(type, ctx);
  });
};

const unionNameAnnotation = (annotation: Annotation, ctx: Context): Annotation => {
  const resolved = resolveParameter(annotation, ctx);
  const { shape, references } = readAnnotation(resolved, ctx);
  if (references[0] || !ctx.ts.isUnionTypeNode(shape.node)) return references[0] ?? resolved;
  const alternatives = nonNullishSyntax(shape, ctx);
  const single = alternatives[0];
  return alternatives.length === 1 && single ? { node: single, scope: shape.scope } : resolved;
};

const findCandidates = (
  concrete: readonly Type[],
  branch: Annotation,
  ctx: Context,
): readonly Type[] => {
  const exact = concreteAnnotationType(branch, ctx);
  if (exact && concrete.includes(exact)) return [exact];
  const references = concrete.filter((member) => matchesScopedReference(member, branch, ctx));
  return references.length > 0
    ? references
    : concrete.filter((member) => matchesScopedProperties(member, branch, ctx));
};

const pairBranches = (
  type: UnionType,
  concrete: readonly Type[],
  branches: readonly Annotation[],
  ctx: Context,
): Result<ReadonlyMap<Type, Annotation>> => {
  const paired = new Map<Type, Annotation>();
  for (const branch of branches) {
    const candidates = findCandidates(concrete, branch, ctx);
    const [candidate] = candidates;
    if (candidates.length !== 1 || !candidate || paired.has(candidate)) {
      return rejected(
        `GraphQL cannot uniquely match union member ${branch.node.getText()} in ${ctx.checker.typeToString(type)}`,
      );
    }
    paired.set(candidate, branch);
  }
  return paired.size === concrete.length
    ? ok(paired)
    : rejected(`GraphQL cannot match all union members in ${ctx.checker.typeToString(type)}`);
};

const legacyIdentifier = (a: Annotation, { ts }: Context): string | undefined =>
  ts.isTypeReferenceNode(a.node) && ts.isIdentifier(a.node.typeName)
    ? a.node.typeName.text
    : undefined;

const legacyUnionIdentifier = (
  annotation: Annotation,
  branchCount: number,
  ctx: Context,
): string | undefined => {
  const concrete = concreteAnnotationType(annotation, ctx);
  if (!concrete) return undefined;
  const { shape, references } = readAnnotation(annotation, ctx);
  if (!ctx.ts.isUnionTypeNode(shape.node) || references.length > 1) return undefined;
  if (nonNullishSyntax(shape, ctx).length !== branchCount) return undefined;
  const [reference] = references;
  return reference ? legacyIdentifier(reference, ctx) : ctx.checker.typeToString(concrete);
};

const legacyUnionNames = (
  annotation: Annotation,
  branches: readonly Annotation[],
  ctx: Context,
) => {
  const name = legacyUnionIdentifier(annotation, branches.length, ctx);
  if (!name) return undefined;
  const names = branches.map((branch) => legacyIdentifier(branch, ctx));
  if (names.some((member) => member === undefined) || new Set(names).size !== branches.length)
    return undefined;
  return {
    name,
    members: new Map(branches.map((branch) => [branch, legacyIdentifier(branch, ctx)])),
  };
};

const projectMembers = function* (
  paired: ReadonlyMap<Type, Annotation>,
  legacy: ReturnType<typeof legacyUnionNames>,
  ctx: Context,
  depth: number,
): OutputRead<readonly GraphqlNamedUnionMember[] | undefined> {
  const members: GraphqlNamedUnionMember[] = [];
  for (const [candidate, branch] of paired) {
    const output = yield* project(candidate, branch, depth + 1, ctx);
    if (output.kind !== 'ok') return output;
    if (output.value.kind !== 'object') return ok(undefined);
    const name = yield* nameAt(branch, ctx);
    if (name.kind !== 'ok') return name;
    members.push({
      name: legacy?.members.get(branch) ?? name.value.name,
      identity: JSON.stringify(name.value.identity),
      type: output.value,
    });
  }
  return ok(members);
};

const projectUnion = function* (
  type: UnionType,
  annotation: Annotation,
  ctx: Context,
  depth: number,
): OutputRead<GraphqlOutputTypeInfo> {
  const concrete = type.types.filter((member) => !isNullish(member, ctx));
  const branches = annotatedBranches(annotation, ctx);
  if (branches.kind !== 'ok') return branches;
  const [only] = branches.value;
  if (only && branches.value.length === 1)
    return yield* projectSingleUnionBranch(type, only, ctx, depth);
  if (!concrete.every((member) => isObjectType(member, ctx))) return ok(ctx.extract(type, depth));
  const paired = pairBranches(type, concrete, branches.value, ctx);
  if (paired.kind !== 'ok') return paired;
  return yield* buildNamedUnion(type, annotation, paired.value, branches.value, ctx, depth);
};

const projectSingleUnionBranch = function* (
  type: UnionType,
  branch: Annotation,
  ctx: Context,
  depth: number,
): OutputRead<GraphqlOutputTypeInfo> {
  const concrete = ctx.checker.getNonNullableType(type);
  const output = yield* project(concrete, branch, depth + 1, ctx);
  return output.kind === 'ok' ? ok(nullableOutput(output.value, concrete !== type)) : output;
};

const buildNamedUnion = function* (
  type: UnionType,
  annotation: Annotation,
  paired: ReadonlyMap<Type, Annotation>,
  branches: readonly Annotation[],
  ctx: Context,
  depth: number,
): OutputRead<GraphqlOutputTypeInfo> {
  const naming = unionNameAnnotation(annotation, ctx);
  const legacy = legacyUnionNames(naming, branches, ctx);
  const members = yield* projectMembers(paired, legacy, ctx, depth);
  if (members.kind !== 'ok') return members;
  if (!members.value) return ok(ctx.extract(type, depth));
  const name = yield* nameAt(naming, ctx);
  if (name.kind !== 'ok') return name;
  return ok({
    kind: 'graphqlNamedUnion',
    name: legacy?.name ?? name.value.name,
    identity: JSON.stringify(name.value.identity),
    nullable: paired.size !== type.types.length,
    members: members.value,
    useDiscriminator: !legacy,
  });
};

const promiseAnnotation = (
  annotation: Annotation | undefined,
  ctx: Context,
): Annotation | undefined => {
  if (!annotation) return undefined;
  const { shape } = readAnnotation(annotation, ctx);
  const node =
    ctx.ts.isTypeReferenceNode(shape.node) &&
    isLibraryReference(shape, ['Promise'], ctx) &&
    shape.node.typeArguments?.[0];
  return node ? { node, scope: shape.scope } : undefined;
};

const scalarLoader = (options: ScalarOptions) => {
  const codecs = new Map<string, ReturnType<typeof loadGraphqlScalar>>();
  return (ref: GraphqlScalarRef) => {
    const key = JSON.stringify([ref.modulePath, ref.exportName]);
    const cached = codecs.get(key);
    if (cached) return cached;
    const codec = loadGraphqlScalar(ref, options);
    codecs.set(key, codec);
    return codec;
  };
};

export const projectResolverOutput = async (
  type: Type,
  declaration: MethodDeclaration,
  classNode: ClassDeclaration,
  reader: OutputChecker,
  options: ScalarOptions,
) => {
  const { checker, ts, program } = reader;
  const ctx: Context = {
    checker,
    ts,
    program,
    extract: createTypeExtractor(ts, checker, 'always').extractType,
  };
  const annotation = declaration.type && {
    node: declaration.type,
    scope: scopeOfOwner(classNode, declaration.parent, reader),
  };
  const awaited = promiseValue(type, ctx);
  const walk = awaited
    ? project(awaited, promiseAnnotation(annotation, ctx), 0, ctx)
    : project(type, annotation, 0, ctx);
  const loadScalar = scalarLoader(options);
  let step = walk.next();
  while (!step.done) {
    step = walk.next(await loadScalar(step.value));
  }
  return step.value;
};
