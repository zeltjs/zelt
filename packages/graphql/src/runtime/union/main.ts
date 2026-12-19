import type { GraphQLSchema } from 'graphql';
import { isUnionType } from 'graphql';
import type { TypeReader } from '../../read/main';
import type { Invocation } from '../invocation/main';
import { parseInvocation } from '../invocation/main';

const TAG = '__typename';
export const isTypename = (name: string): boolean => name === TAG;

/** `__typename` is runtime metadata for union resolution, not a GraphQL field. */
export type GraphqlTypenameTag = {
  readonly literal: string | undefined;
  readonly optional: boolean;
};

export const readTypename = (
  symbol: import('typescript').Symbol | undefined,
  reader: TypeReader,
): GraphqlTypenameTag | undefined => {
  if (!symbol) return undefined;
  const type = reader.checker.getTypeOfSymbol(symbol);
  return {
    literal: type.isStringLiteral() ? type.value : undefined,
    optional: Boolean(symbol.flags & reader.ts.SymbolFlags.Optional),
  };
};

export const typenameOf = (value: unknown): unknown =>
  typeof value === 'object' && value !== null ? Reflect.get(value, TAG) : undefined;

/** @throws {Error} */
export const unionCheck = (
  name: string,
  tag: GraphqlTypenameTag | undefined,
  check: Invocation | undefined,
): UnionChecks[string] => {
  if (tag && (tag.optional || tag.literal !== name))
    throw new Error(`${name}.__typename must be the literal '${name}'`);
  if (check) return check;
  if (tag) return 'typename';
  throw new Error(`Union member ${name} needs __typename or @IsTypeOf<${name}>()`);
};

// SDL names the members but cannot encode which of them promise a discriminating tag.
export type UnionChecks = Readonly<Record<string, 'typename' | Invocation>>;

export const parseUnionChecks = (raw: unknown): UnionChecks | undefined => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const checks = new Map<string, 'typename' | Invocation>();
  for (const [name, entry] of Object.entries(raw)) {
    const check = entry === 'typename' ? 'typename' : parseInvocation(entry);
    if (!check) return undefined;
    checks.set(name, check);
  }
  return Object.fromEntries(checks);
};

/** @throws {Error} */
export const validateUnionChecks = (schema: GraphQLSchema, raw: unknown = {}): UnionChecks => {
  const checks = parseUnionChecks(raw);
  if (!checks) throw new Error('Invalid GraphQL union checks');
  const members = new Set(
    Object.values(schema.getTypeMap())
      .filter(isUnionType)
      .flatMap((union) => union.getTypes().map((member) => member.name)),
  );
  for (const name of Object.keys(checks)) {
    if (!members.delete(name)) throw new Error(`Unexpected GraphQL union check for ${name}`);
  }
  for (const name of members) throw new Error(`Missing GraphQL union check for ${name}`);
  return checks;
};
