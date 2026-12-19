import type {
  GraphqlModelDefinition,
  GraphqlModelProperty,
  GraphqlProvider,
} from '../../../../runtime/model.types';
import { isPublicName } from '../../names/main';
import type { ModelTypeReader } from '../typescript/main';
import { declaredName, isOutputMember, typeText } from '../typescript/main';
import type { Result } from '../typescript/read.types';
import { map, ok, rejected } from '../typescript/read.types';
import { readDependency, readModelValue } from './value.lib';

type Type = import('typescript').Type;
type Symbol = import('typescript').Symbol;

/** A model type: a named, non-generic object type whose properties are its fields. */
export type ModelDeclaration = {
  readonly name: string;
  readonly type: Type;
  readonly location: import('typescript').Declaration;
  readonly properties: ReadonlyMap<string, Symbol>;
};

const namedObject = (type: Type, reader: ModelTypeReader): string | undefined => {
  const isGeneric = (type.aliasTypeArguments ?? []).length > 0;
  if (!(type.flags & reader.ts.TypeFlags.Object) || isGeneric) return undefined;
  return declaredName(type);
};

export const readModelDeclaration = (
  type: Type,
  reader: ModelTypeReader,
): Result<ModelDeclaration> => {
  const name = namedObject(type, reader);
  const location = (type.aliasSymbol ?? type.getSymbol())?.declarations?.[0];
  if (name === undefined || !location)
    return rejected(`model must be a named object type; got ${typeText(type, reader)}`);
  if (!isPublicName(name)) return rejected(`invalid GraphQL model name ${name}`);
  const properties = new Map(
    reader.checker
      .getPropertiesOfType(type)
      .filter((symbol) => isOutputMember(symbol, reader))
      .map((symbol) => [symbol.name, symbol]),
  );
  return ok({ name, type, location, properties });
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
  // At the model declaration the checker excludes absence from a present value's type,
  // including mapped properties that have no declaration of their own.
  const type = reader.checker.getTypeOfSymbolAtLocation(symbol, model.location);
  if (name.startsWith('$'))
    return map(readDependency(type, reader), (value) => ({
      name,
      optional,
      visibility: 'private',
      value,
    }));
  if (!isPublicName(name)) return rejected(`invalid public property ${name}`);
  const result = readModelValue(type, reader, ctx, model.name, name);
  if (result.kind === 'rejected')
    return rejected(`unsupported public property ${model.name}.${name}: ${result.reason}`);
  return ok({ name, optional, visibility: 'public', value: result.value });
};

export const readModelDefinition = (
  plan: ModelPlan,
  reader: ModelTypeReader,
  ctx: import('../../output/codegen').GraphqlTypeContext,
): Result<GraphqlModelDefinition> => {
  const properties: GraphqlModelProperty[] = [];
  for (const key of plan.declaration.properties.keys()) {
    if (plan.relations.has(key)) continue;
    const property = readModelProperty(plan.declaration, key, reader, ctx);
    if (property.kind === 'rejected') return property;
    properties.push(property.value);
  }
  return ok(
    plan.providers.length === 0
      ? { kind: 'identity', properties }
      : { kind: 'grouped', properties, providers: plan.providers },
  );
};

export type ModelPlan = {
  readonly declaration: ModelDeclaration;
  readonly relations: ReadonlySet<string>;
  readonly providers: readonly GraphqlProvider[];
};
