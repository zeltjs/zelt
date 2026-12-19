import { TYPE_CHECK_MARKER } from '../../../authoring/graphql.decorator';
import type { GeneratedGraphqlBinding } from '../../../runtime/prebuilt/manifest.types';
import type { ModelMethod, ModelResolverInput } from '../model/resolver.types';
import type { ModelTypeReader } from '../model/typescript/main';

import type { Result } from '../model/typescript/read.types';
import { ok, rejected } from '../model/typescript/read.types';
import type { OutputGraph, Site } from '../output/main';
import { declarationSource } from '../output/main';
import type { GraphqlUnionMember } from '../output/output.types';

const targets = (node: import('typescript').MethodDeclaration, { checker, ts }: ModelTypeReader) =>
  (ts.getDecorators(node) ?? []).flatMap(({ expression }) => {
    const type = checker.getTypeAtLocation(expression);
    const marker = checker.getPropertyOfType(type, TYPE_CHECK_MARKER);
    if (!marker) return [];
    const target = checker.getNonNullableType(checker.getTypeOfSymbol(marker));
    const annotation = ts.isCallExpression(expression) ? expression.typeArguments?.[0] : undefined;
    return [{ type: target, node: annotation }];
  });

const acceptsUnknown = (
  signature: import('typescript').Signature,
  reader: ModelTypeReader,
): boolean => {
  const parameters = signature.getParameters();
  const [param] = parameters;
  return (
    parameters.length === 1 &&
    param !== undefined &&
    Boolean(reader.checker.getTypeOfSymbol(param).flags & reader.ts.TypeFlags.Unknown)
  );
};

export const readTypeCheck = (
  {
    declaration: node,
    signature,
    returnType,
  }: Pick<ModelMethod, 'declaration' | 'signature' | 'returnType'>,
  reader: ModelTypeReader,
): Result<Site> => {
  const types = targets(node, reader);
  const [target] = types;
  if (types.length !== 1 || !target)
    return rejected('@IsTypeOf requires one concrete named object type');
  if (!acceptsUnknown(signature, reader))
    return rejected('@IsTypeOf requires one unknown parameter');
  if (returnType !== reader.checker.getBooleanType())
    return rejected('@IsTypeOf must return boolean or Promise<boolean>');
  return ok(target);
};

/** @throws {Error} */
const validateMember = (
  name: string,
  member: Pick<GraphqlUnionMember, 'typename'>,
  hasCheck: boolean,
): void => {
  const tag = member.typename;
  if (!tag) {
    if (!hasCheck) throw new Error(`Union member ${name} needs __typename or @IsTypeOf<${name}>()`);
    return;
  }
  if (tag.optional || tag.literal !== name)
    throw new Error(`${name}.__typename must be the literal '${name}'`);
};

/** @throws {Error} */
export const bindTypeChecks = (
  inputs: readonly ModelResolverInput[],
  graph: OutputGraph,
  members: ReadonlyMap<object, Pick<GraphqlUnionMember, 'name' | 'typename'>>,
): Record<string, GeneratedGraphqlBinding> => {
  const checks = new Map<string, GeneratedGraphqlBinding>();
  for (const input of inputs)
    for (const { site, resolver, method } of input.typeChecks) {
      const source = declarationSource(site, input, graph);
      const name = members.get(source)?.name;
      if (!name)
        throw new Error(
          `${resolver}.${method}: @IsTypeOf requires a concrete named object type used as a union member`,
        );
      if (checks.has(name)) throw new Error(`Duplicate @IsTypeOf for ${name}`);
      checks.set(name, { resolver, method });
    }
  for (const member of members.values())
    validateMember(member.name, member, checks.has(member.name));
  return Object.fromEntries(checks);
};
