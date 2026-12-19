import type { GraphQLSchema } from 'graphql';
import { getNamedType, isEnumType, isInterfaceType, isObjectType } from 'graphql';

export type EnumDeclarations = Readonly<Record<string, readonly string[]>>;
export type EnumMembership = (name: string, value: unknown) => boolean;

const enumName = (value: string): string => {
  const normalized = value
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase();
  const name = normalized.length > 0 ? normalized : 'VALUE';
  return /^[A-Z_]/.test(name) ? name : `_${name}`;
};

/** @throws {Error} */
const enumMapping = (name: string, values: readonly string[]) => {
  const entries = values.map((value) => [value, enumName(value)] as const);
  const names = entries.map(([, wire]) => wire);
  if (new Set(names).size !== values.length)
    throw new Error(
      `Duplicate GraphQL enum value in ${name} after normalization: ${names.join(', ')}`,
    );
  return new Map(entries);
};

/** @throws {Error} */
export const renderEnum = (name: string, values: readonly string[]): string => {
  const names = [...enumMapping(name, values).values()];
  return `enum ${name} {\n${names.map((value) => `  ${value}`).join('\n')}\n}`;
};

export const parseEnums = (raw: unknown): EnumDeclarations | undefined => {
  if (typeof raw !== 'object' || !raw || Array.isArray(raw)) return undefined;
  const entries: [string, readonly string[]][] = [];
  for (const [name, values] of Object.entries(raw)) {
    if (!Array.isArray(values) || !values.every((value: unknown) => typeof value === 'string'))
      return undefined;
    entries.push([name, values]);
  }
  return Object.fromEntries(entries);
};

// Input-only enums use GraphQL's own names and need no TypeScript literals.
const outputEnums = (schema: GraphQLSchema) => {
  const names = new Set<string>();
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__') || !(isObjectType(type) || isInterfaceType(type))) continue;
    for (const field of Object.values(type.getFields())) {
      const base = getNamedType(field.type);
      if (isEnumType(base)) names.add(base.name);
    }
  }
  return names;
};

/** @throws {Error} */
export const bindEnums = (
  schema: GraphQLSchema,
  declarations: EnumDeclarations,
): EnumMembership => {
  const pending = outputEnums(schema);
  const members = new Map<string, ReadonlyMap<string, string>>();
  for (const [name, values] of Object.entries(declarations)) {
    const type = schema.getType(name);
    const mapping = enumMapping(name, values);
    if (
      !isEnumType(type) ||
      !pending.delete(name) ||
      type.getValues().length !== mapping.size ||
      [...mapping.values()].some((key) => !type.getValue(key))
    ) {
      throw new Error(`Invalid GraphQL enum definition: ${name}`);
    }
    members.set(name, mapping);
    type.coerceOutputValue = (value) => {
      const wire = typeof value === 'string' ? mapping.get(value) : undefined;
      if (!wire) throw new Error(`Invalid GraphQL enum value for ${name}`);
      return wire;
    };
  }
  if (pending.size)
    throw new Error(
      `Missing GraphQL enum definitions: ${[...pending].join(', ')}; rebuild the endpoint`,
    );
  return (name, value) => typeof value === 'string' && members.get(name)?.has(value) === true;
};
