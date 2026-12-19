import type { GeneratedGraphqlBinding } from '../../../runtime/prebuilt/manifest.types';
import type { UnionChecks } from '../../../runtime/union/main';
import { unionCheck } from '../../../runtime/union/main';
import type { ModelResolverInput } from '../model/resolver.types';
import type { GraphqlUnionMember } from '../output/output.types';

/** @throws {Error} */
export const bindTypeChecks = (
  inputs: readonly ModelResolverInput[],
  members: ReadonlyMap<object, Pick<GraphqlUnionMember, 'name' | 'typename'>>,
): UnionChecks => {
  const checks = new Map<string, GeneratedGraphqlBinding>();
  for (const input of inputs)
    for (const { target, invocation } of input.typeChecks) {
      const name = members.get(target)?.name;
      if (!name)
        throw new Error(
          `${invocation.resolver}.${invocation.method}: @IsTypeOf requires a concrete named object type used as a union member`,
        );
      if (checks.has(name)) throw new Error(`Duplicate @IsTypeOf for ${name}`);
      checks.set(name, invocation);
    }
  return Object.fromEntries(
    [...members.values()].map((member) => {
      const binding = checks.get(member.name);
      return [member.name, unionCheck(member.name, member.typename, binding)] as const;
    }),
  );
};
