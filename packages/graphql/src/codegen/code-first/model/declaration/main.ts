import type {
  GraphqlModelDefinition,
  GraphqlModelProperty,
  GraphqlProvider,
} from '../../../../runtime/model.types';
import { isPublicName } from '../../names/main';
import { propertySite } from '../../output/main';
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
  if (name === undefined)
    return rejected(`model must be a named object type; got ${typeText(type, reader)}`);
  if (!isPublicName(name)) return rejected(`invalid GraphQL model name ${name}`);
  const properties = new Map(
    reader.checker
      .getPropertiesOfType(type)
      .filter((symbol) => isOutputMember(symbol, reader))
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
  const site = propertySite(symbol, reader);
  if (name.startsWith('$'))
    return map(readDependency(site.type, reader), (value) => ({ name, optional, value }));
  if (!isPublicName(name)) return rejected(`invalid public property ${name}`);
  const result = readModelValue(site, reader, ctx, model.name, name);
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
