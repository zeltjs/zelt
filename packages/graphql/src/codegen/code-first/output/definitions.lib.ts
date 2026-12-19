import { renderEnum } from '../../../runtime/enum/main';
import { reservedNames } from '../../../runtime/names/main';
import type { GraphqlOutputValue } from '../../../runtime/value/main';
import { renderOutputValue } from '../../../runtime/value/main';
import type { GraphqlBaseOutput } from './output.types';

type Definition =
  | { kind: 'root' | 'builtin' | 'model' | 'scalar' }
  | { kind: 'enum'; source: object; values: readonly string[] }
  | { kind: 'object'; source: object; fields: Map<string, GraphqlOutputValue> }
  | { kind: 'union'; source: object; members: readonly string[] };

export type Definitions = Map<string, Definition>;

export const createDefinitions = (): Definitions =>
  new Map<string, Definition>([...reservedNames].map(([name, kind]) => [name, { kind }]));

export const toPascalCase = (value: string): string => {
  const parts = value.match(/[A-Za-z0-9]+/g) ?? [];
  return parts.map((part) => part.slice(0, 1).toUpperCase() + part.slice(1)).join('') || 'Value';
};

export const toGraphqlTypeName = (value: string): string => {
  const name = toPascalCase(value);
  return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
};

type OutputDefinition = Extract<GraphqlBaseOutput, { kind: 'enum' | 'object' | 'union' }>;

/** @throws {Error} */
export const claimDefinition = (
  definitions: Definitions,
  type: OutputDefinition,
  hint: string | undefined,
) => {
  const declared = type.name ?? hint;
  if (!declared) throw new Error(`Anonymous ${type.kind} GraphQL output requires a name hint`);
  const name = toGraphqlTypeName(declared);
  const existing = definitions.get(name);
  if (!existing) return { name, fresh: true };
  if (existing.kind !== type.kind)
    throw new Error(
      `GraphQL type name conflict: ${name} is used as both ${existing.kind} and ${type.kind}`,
    );
  if (!type.name || existing.source !== type.source)
    throw new Error(`Duplicate GraphQL ${type.kind} type: ${name}`);
  return { name, fresh: false };
};

/** @throws {Error} */
const printObject = (name: string, fields: ReadonlyMap<string, GraphqlOutputValue>): string => {
  if (!fields.size) throw new Error(`GraphQL object ${name} requires at least one public field`);
  const lines = [...fields].map(([key, value]) => `  ${key}: ${renderOutputValue(value)}`);
  return `type ${name} {\n${lines.join('\n')}\n}`;
};

/** @throws {Error} */
const validateReferences = (
  definitions: ReadonlyMap<string, Definition>,
  references: ReadonlySet<string>,
): void => {
  for (const name of references) {
    const definition = definitions.get(name);
    if (!definition || definition.kind === 'root')
      throw new Error(`Unregistered GraphQL type referenced: ${name}`);
  }
};

/** @throws {Error} */
export const renderDefinitions = (
  definitions: ReadonlyMap<string, Definition>,
  references: ReadonlySet<string>,
): string[] => {
  validateReferences(definitions, references);
  const scalars: string[] = [];
  const objects: string[] = [];
  const enums: string[] = [];
  const unions: string[] = [];
  for (const [name, definition] of definitions) {
    if (definition.kind === 'scalar') scalars.push(`scalar ${name}`);
    if (definition.kind === 'object') objects.push(printObject(name, definition.fields));
    if (definition.kind === 'enum') enums.push(renderEnum(name, definition.values));
    if (definition.kind === 'union')
      unions.push(`union ${name} = ${definition.members.join(' | ')}`);
  }
  return [...scalars, ...objects, ...enums, ...unions];
};
