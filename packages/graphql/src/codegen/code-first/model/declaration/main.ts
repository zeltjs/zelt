import type {
  GraphqlModelDefinition,
  GraphqlModelProperty,
  GraphqlProvider,
} from '../../../../runtime/model.types';
import type { ModelTypeReader } from '../typescript/main';
import { isPublicProperty, typeText } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { ok, rejected } from '../typescript/read.types';
import { readDependency, readModelValue } from './value.lib';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;

/** A model type: a named, non-generic object type whose properties are its fields. */
export type ModelDeclaration = {
  readonly name: string;
  readonly type: Type;
  readonly properties: ReadonlyMap<string, Symbol>;
};

export const isPublicName = (name: string): boolean =>
  !name.startsWith('__') && /^[_A-Za-z][_0-9A-Za-z]*$/.test(name);

const ANONYMOUS_SYMBOLS = new Set([undefined, '__type', '__object']);

const namedObject = (type: Type, reader: ModelTypeReader): string | undefined => {
  const isGeneric = (type.aliasTypeArguments ?? []).length > 0;
  const name = (type.aliasSymbol ?? type.getSymbol())?.name;
  if (!(type.flags & reader.ts.TypeFlags.Object) || isGeneric) return undefined;
  return ANONYMOUS_SYMBOLS.has(name) ? undefined : name;
};

export const readModelDeclaration = (
  type: Type,
  reader: ModelTypeReader,
): Result<ModelDeclaration> => {
  const name = namedObject(type, reader);
  if (name === undefined)
    return rejected(`model must be a named object type; got ${typeText(type, reader)}`);
  if (!isPublicName(name)) return rejected(`invalid GraphQL model name ${name}`);
  const properties = new Map(
    reader.checker
      .getPropertiesOfType(type)
      .filter((symbol) => isPublicProperty(symbol, reader))
      .map((symbol) => [symbol.name, symbol]),
  );
  return ok({ name, type, properties });
};

/** A property is public unless its name starts with `$`; public ones must have a GraphQL value. */
const readModelProperty = (
  model: ModelDeclaration,
  name: string,
  reader: ModelTypeReader,
  ctx: import('../../output/codegen').GraphqlTypeContext,
): Result<GraphqlModelProperty> => {
  const symbol = model.properties.get(name);
  if (!symbol) return rejected(`${model.name} has no property ${name}`);
  const optional = Boolean(symbol.flags & reader.ts.SymbolFlags.Optional);
  const type = reader.checker.getTypeOfSymbol(symbol);
  if (name.startsWith('$')) return ok({ name, optional, value: readDependency(type, reader) });
  if (!isPublicName(name)) return rejected(`invalid public property ${name}`);
  const result = readModelValue(type, reader, ctx, model.name, name);
  if (result.kind === 'rejected')
    return rejected(`unsupported public property ${model.name}.${name}: ${result.reason}`);
  return ok({ name, optional, value: result.value });
};

const isScalarId = (property: GraphqlModelProperty): boolean =>
  property.name === 'id' &&
  !property.optional &&
  property.value.kind === 'scalar' &&
  (property.value.name === 'ID' || property.value.name === 'string');

export const readModelDefinition = (
  plan: ModelPlan,
  reader: ModelTypeReader,
  ctx: import('../../output/codegen').GraphqlTypeContext,
): Result<GraphqlModelDefinition> => {
  const properties: GraphqlModelProperty[] = [];
  for (const key of plan.keys) {
    const property = readModelProperty(plan.declaration, key, reader, ctx);
    if (property.kind === 'rejected') return property;
    properties.push(property.value);
  }
  if (!properties.some(isScalarId))
    return rejected(`model ${plan.declaration.name} requires a non-null scalar id`);
  return ok(
    plan.providers.length === 0
      ? { kind: 'identity', properties }
      : { kind: 'grouped', properties, providers: plan.providers },
  );
};

export type ModelPlan = {
  readonly declaration: ModelDeclaration;
  readonly keys: readonly string[];
  readonly providers: readonly GraphqlProvider[];
};
