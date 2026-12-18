import { TYPE_CHECK_MARKER } from '../../../authoring/graphql.decorator';
import type { GeneratedGraphqlBinding } from '../../../runtime/prebuilt/manifest.types';
import type { ModelMethod, ModelResolverInput } from '../model/resolver.types';
import type { ModelTypeReader } from '../model/typescript/main';

import type { Result } from '../model/typescript/read.types';
import { ok, rejected } from '../model/typescript/read.types';
import type { GraphqlNamedUnionMember } from '../output/codegen';

type Type = import('typescript').Type;

const targets = (node: import('typescript').MethodDeclaration, { checker, ts }: ModelTypeReader) =>
  (ts.getDecorators(node) ?? []).flatMap(({ expression }) => {
    const type = checker.getTypeAtLocation(expression);
    const marker = checker.getPropertyOfType(type, TYPE_CHECK_MARKER);
    return marker ? [checker.getNonNullableType(checker.getTypeOfSymbol(marker))] : [];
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
): Result<Type> => {
  const types = targets(node, reader);
  const [target] = types;
  if (types.length !== 1 || !target || !(target.flags & reader.ts.TypeFlags.Object))
    return rejected('@IsTypeOf requires one concrete named object type');
  if (!acceptsUnknown(signature, reader))
    return rejected('@IsTypeOf requires one unknown parameter');
  if (returnType !== reader.checker.getBooleanType())
    return rejected('@IsTypeOf must return boolean or Promise<boolean>');
  return ok(target);
};

/** @throws {Error} */
const validateMember = (name: string, member: GraphqlNamedUnionMember, hasCheck: boolean): void => {
  const tag =
    member.type.kind === 'object'
      ? member.type.properties.find((p) => p.name === '__typename')
      : undefined;
  if (!tag) {
    if (!hasCheck) throw new Error(`Union member ${name} needs __typename or @IsTypeOf<${name}>()`);
    return;
  }
  if (tag.optional || tag.type.kind !== 'literal' || tag.type.value !== name)
    throw new Error(`${name}.__typename must be the literal '${name}'`);
};

/** @throws {Error} */
export const bindTypeChecks = (
  inputs: readonly ModelResolverInput[],
  members: ReadonlyMap<string, GraphqlNamedUnionMember>,
): Record<string, GeneratedGraphqlBinding> => {
  const names = new Map([...members].map(([name, member]) => [member.source, name]));
  const checks = new Map<string, GeneratedGraphqlBinding>();
  for (const { target, resolver, method } of inputs.flatMap((input) => input.typeChecks)) {
    const name = names.get(target);
    if (!name)
      throw new Error(`${resolver}.${method}: @IsTypeOf target must be a concrete union member`);
    if (checks.has(name)) throw new Error(`Duplicate @IsTypeOf for ${name}`);
    checks.set(name, { resolver, method });
  }
  for (const [name, member] of members) validateMember(name, member, checks.has(name));
  return Object.fromEntries(checks);
};
