import { basename } from 'node:path';
import { getReferenceTypeArguments } from '@zeltjs/decorator-metadata/inspect';
import { compareCodeUnits, toGraphqlTypeName, toPascalCase } from './graphql-name.lib';
import type { UnionMemberLiterals } from './graphql-type-registry.lib';

type TS = typeof import('typescript');
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;
type TSProgram = import('typescript').Program;
type TSTypeNode = import('typescript').TypeNode;
type TSSymbol = import('typescript').Symbol;
type TSDeclaration = import('typescript').Declaration;

export type TsOutputReader = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly ts: TS;
  readonly readModelName?: (type: TSType) => string | undefined;
  readonly readCustomScalarName?: (type: TSType, typeNode?: TSTypeNode) => string | undefined;
};

export type DeclaredGraphqlName = {
  readonly name: string;
  readonly identity: string;
  readonly label: string;
  readonly baseName: string;
};

const ANONYMOUS_SYMBOL_NAMES = new Set(['__type', '__object', '__function', '']);

const STRUCTURAL_STDLIB_NAMES = new Set([
  'Pick',
  'Omit',
  'Record',
  'Readonly',
  'NonNullable',
  'Exclude',
  'Extract',
  'Awaited',
  'Array',
  'ReadonlyArray',
  'Promise',
  'PromiseLike',
]);

export const isDefaultLibDeclaration = (decl: TSDeclaration, program: TSProgram): boolean => {
  const sf = decl.getSourceFile();
  return program.isSourceFileDefaultLibrary(sf) || sf.hasNoDefaultLib;
};

export const isDefaultLibSymbol = (symbol: TSSymbol | undefined, program: TSProgram): boolean =>
  Boolean(symbol?.declarations?.some((decl) => isDefaultLibDeclaration(decl, program)));

export const isGraphqlIdMarker = (type: TSType, { checker }: TsOutputReader): boolean => {
  const brand = checker.getPropertyOfType(type, '__zeltGraphqlScalar');
  if (!brand || !checker.isTypeAssignableTo(type, checker.getStringType())) return false;
  const value = checker.getNonNullableType(checker.getTypeOfSymbol(brand));
  return value.isStringLiteral() && value.value === 'ID';
};

const symbolIdentity = (symbol: TSSymbol): string => {
  const decl = symbol.declarations?.[0];
  if (!decl) return `sym:${symbol.getName()}`;
  return `${decl.getSourceFile().fileName}:${decl.pos}:${symbol.getName()}`;
};

const declarationLabel = (symbol: TSSymbol, label: string): string => {
  const decl = symbol.declarations?.[0];
  if (!decl) return label;
  const source = decl.getSourceFile();
  const { line } = source.getLineAndCharacterOfPosition(decl.getStart(source));
  return `${label} (${basename(source.fileName)}:${line + 1})`;
};

const enumMemberName = (
  decl: import('typescript').EnumMember,
  symbol: TSSymbol,
  reader: TsOutputReader,
): DeclaredGraphqlName | undefined => {
  const enumName = decl.parent.name.text;
  if (decl.parent.members.length === 1) {
    const parent = reader.checker.getSymbolAtLocation(decl.parent.name);
    return parent ? combineSymbolAndArgs(parent, [], [], reader, 0) : undefined;
  }
  const memberName = symbol.getName();
  const name = toGraphqlTypeName(`${enumName}_${memberName}`);
  return {
    name,
    identity: symbolIdentity(symbol),
    label: declarationLabel(symbol, `${enumName}.${memberName}`),
    baseName: name,
  };
};

const readEnumName = (type: TSType, reader: TsOutputReader): DeclaredGraphqlName | undefined => {
  const sym = type.getSymbol();
  if (!sym) return undefined;
  if ((sym.flags & (reader.ts.SymbolFlags.RegularEnum | reader.ts.SymbolFlags.ConstEnum)) !== 0) {
    return combineSymbolAndArgs(sym, [], [], reader, 0);
  }
  const decl = sym.declarations?.[0];
  return decl && reader.ts.isEnumMember(decl) ? enumMemberName(decl, sym, reader) : undefined;
};

type ResolvedNodeAlias = {
  readonly symbol: TSSymbol;
  readonly typeArgs: readonly TSType[];
  readonly argNodes: readonly TSTypeNode[];
};

const unwrapAliasSymbol = (symbol: TSSymbol, reader: TsOutputReader): TSSymbol =>
  (symbol.flags & reader.ts.SymbolFlags.Alias) !== 0
    ? reader.checker.getAliasedSymbol(symbol)
    : symbol;

const isUserTypeAlias = (symbol: TSSymbol, reader: TsOutputReader): boolean => {
  const decl = symbol.declarations?.[0];
  return (
    decl !== undefined &&
    reader.ts.isTypeAliasDeclaration(decl) &&
    !isDefaultLibDeclaration(decl, reader.program)
  );
};

const resolveMatchingNodeAlias = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): ResolvedNodeAlias | undefined => {
  if (!typeNode || !reader.ts.isTypeReferenceNode(typeNode)) return undefined;
  const raw = reader.checker.getSymbolAtLocation(typeNode.typeName);
  if (!raw) return undefined;
  const symbol = unwrapAliasSymbol(raw, reader);
  if (!isUserTypeAlias(symbol, reader)) return undefined;
  if (reader.checker.getTypeFromTypeNode(typeNode) !== type) return undefined;
  const argNodes = typeNode.typeArguments ?? [];
  const typeArgs = argNodes.map((n) => reader.checker.getTypeFromTypeNode(n));
  return { symbol, typeArgs, argNodes };
};

const primitiveArgName = (
  type: TSType,
  reader: TsOutputReader,
): DeclaredGraphqlName | undefined => {
  const { flags } = type;
  const { TypeFlags } = reader.ts;
  if (isGraphqlIdMarker(type, reader)) {
    return { name: 'ID', identity: 'scalar:ID', label: 'ID', baseName: 'ID' };
  }
  if ((flags & TypeFlags.Boolean) !== 0) {
    return { name: 'Boolean', identity: 'prim:Boolean', label: 'boolean', baseName: 'Boolean' };
  }
  if ((flags & TypeFlags.String) !== 0) {
    return { name: 'String', identity: 'prim:String', label: 'string', baseName: 'String' };
  }
  if ((flags & TypeFlags.Number) !== 0) {
    return { name: 'Float', identity: 'prim:Float', label: 'number', baseName: 'Float' };
  }
  return undefined;
};

const stringOrNumberLiteralArgName = (type: TSType): DeclaredGraphqlName | undefined => {
  if (type.isStringLiteral()) {
    if (!/[A-Za-z0-9]/.test(type.value)) return undefined;
    const name = toPascalCase(type.value);
    return {
      name,
      identity: `lit:str:${JSON.stringify(type.value)}`,
      label: JSON.stringify(type.value),
      baseName: name,
    };
  }
  if (type.isNumberLiteral() && Number.isInteger(type.value) && type.value >= 0) {
    const name = String(type.value);
    return { name, identity: `lit:num:${name}`, label: name, baseName: name };
  }
  return undefined;
};

const literalArgName = (type: TSType, reader: TsOutputReader): DeclaredGraphqlName | undefined => {
  const simple = stringOrNumberLiteralArgName(type);
  if (simple) return simple;
  if ((type.flags & reader.ts.TypeFlags.BooleanLiteral) === 0) return undefined;
  const text = reader.checker.typeToString(type);
  const name = text === 'true' ? 'True' : 'False';
  return { name, identity: `lit:bool:${text}`, label: text, baseName: name };
};

const nameSpecialTypeArgument = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
): DeclaredGraphqlName | undefined => {
  const modelName = reader.readModelName?.(type);
  if (modelName) {
    return {
      name: modelName,
      identity: `model:${modelName}`,
      label: modelName,
      baseName: modelName,
    };
  }
  const scalarName = reader.readCustomScalarName?.(type, typeNode);
  if (scalarName) {
    const gql = toGraphqlTypeName(scalarName);
    return { name: gql, identity: `scalar:${gql}`, label: scalarName, baseName: gql };
  }
  return primitiveArgName(type, reader) ?? literalArgName(type, reader);
};

const nameArrayTypeArgument = (
  type: TSType,
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  const elem = reader.checker.getIndexTypeOfType(type, reader.ts.IndexKind.Number);
  const inner = elem ? nameTypeArgument(elem, undefined, reader, depth + 1) : undefined;
  if (!inner) return undefined;
  return {
    name: `${inner.name}List`,
    identity: `list:[${inner.identity}]`,
    label: `${inner.label}[]`,
    baseName: 'List',
  };
};

const nameTypeArgument = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  depth = 0,
): DeclaredGraphqlName | undefined => {
  if (depth > 20) return undefined;
  const special = nameSpecialTypeArgument(type, typeNode, reader);
  if (special) return special;
  if (reader.checker.isArrayType(type)) return nameArrayTypeArgument(type, reader, depth);
  return nameNullableOrDeclaredArg(type, typeNode, reader, depth);
};

const nameNullableOrDeclaredArg = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  const direct = readDeclaredGraphqlName(type, typeNode, reader, depth + 1);
  if (direct) return direct;
  if (!type.isUnion()) return undefined;
  const hasNullish = type.types.some(
    (m) => (m.flags & (reader.ts.TypeFlags.Null | reader.ts.TypeFlags.Undefined)) !== 0,
  );
  if (!hasNullish) return undefined;
  const nonNull = reader.checker.getNonNullableType(type);
  const inner = nameTypeArgument(nonNull, undefined, reader, depth + 1);
  return inner
    ? {
        name: `${inner.name}OrNull`,
        identity: `nullable:[${inner.identity}]`,
        label: `${inner.label} | null`,
        baseName: inner.baseName,
      }
    : undefined;
};

const combineStdlibSymbol = (
  base: string,
  args: readonly TSType[],
  argNodes: readonly (TSTypeNode | undefined)[],
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  if ((base === 'Partial' || base === 'Required') && args.length === 1 && args[0]) {
    const inner = nameTypeArgument(args[0], argNodes[0], reader, depth + 1);
    return inner
      ? {
          name: toGraphqlTypeName(`${base}_${inner.name}`),
          identity: `stdlib:${base}[${inner.identity}]`,
          label: `${base}<${inner.label}>`,
          baseName: base,
        }
      : undefined;
  }
  return undefined;
};

const collectNamedTypeArgs = (
  args: readonly TSType[],
  argNodes: readonly (TSTypeNode | undefined)[],
  reader: TsOutputReader,
  depth: number,
): readonly DeclaredGraphqlName[] | undefined => {
  const namedArgs: DeclaredGraphqlName[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const named = arg ? nameTypeArgument(arg, argNodes[i], reader, depth + 1) : undefined;
    if (!named) return undefined;
    namedArgs.push(named);
  }
  return namedArgs;
};

const combineSymbolAndArgs = (
  symbol: TSSymbol,
  args: readonly TSType[],
  argNodes: readonly (TSTypeNode | undefined)[],
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  const base = symbol.getName();
  if (ANONYMOUS_SYMBOL_NAMES.has(base)) return undefined;
  if (isDefaultLibSymbol(symbol, reader.program)) {
    return STRUCTURAL_STDLIB_NAMES.has(base)
      ? undefined
      : combineStdlibSymbol(base, args, argNodes, reader, depth);
  }
  const baseId = symbolIdentity(symbol);
  if (args.length === 0) {
    return {
      name: toGraphqlTypeName(base),
      identity: baseId,
      label: declarationLabel(symbol, base),
      baseName: base,
    };
  }
  const namedArgs = collectNamedTypeArgs(args, argNodes, reader, depth);
  if (!namedArgs) return undefined;
  return {
    name: toGraphqlTypeName([base, ...namedArgs.map((a) => a.name)].join('_')),
    identity: `${baseId}<${namedArgs.map((a) => a.identity).join(',')}>`,
    label: declarationLabel(symbol, `${base}<${namedArgs.map((a) => a.label).join(', ')}>`),
    baseName: base,
  };
};

export const genericBaseSymbolName = (type: TSType, reader: TsOutputReader): string | undefined => {
  const sym = type.aliasSymbol ?? type.getSymbol();
  if (!sym) return undefined;
  const name = sym.getName();
  if (ANONYMOUS_SYMBOL_NAMES.has(name) || isDefaultLibSymbol(sym, reader.program)) return undefined;
  return name;
};

const readFromNodeAlias = (
  nodeAlias: ResolvedNodeAlias | undefined,
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  if (!nodeAlias) return undefined;
  return combineSymbolAndArgs(
    nodeAlias.symbol,
    nodeAlias.typeArgs,
    nodeAlias.argNodes,
    reader,
    depth,
  );
};

const readDeclaredFromSymbol = (
  type: TSType,
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  if (type.aliasSymbol) {
    return combineSymbolAndArgs(type.aliasSymbol, type.aliasTypeArguments ?? [], [], reader, depth);
  }
  const symbol = type.getSymbol();
  if (!symbol || type.isUnion()) return undefined;
  const refArgs = getReferenceTypeArguments(type, reader.checker, reader.ts);
  return combineSymbolAndArgs(symbol, refArgs, [], reader, depth);
};

const readDeclaredNameWithAlias = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  depth: number,
): DeclaredGraphqlName | undefined => {
  const nodeAlias = resolveMatchingNodeAlias(type, typeNode, reader);
  if (nodeAlias && nodeAlias.symbol === (type.aliasSymbol ?? type.getSymbol())) {
    return (
      readFromNodeAlias(nodeAlias, reader, depth) ?? readDeclaredFromSymbol(type, reader, depth)
    );
  }
  return readDeclaredFromSymbol(type, reader, depth) ?? readFromNodeAlias(nodeAlias, reader, depth);
};

export const readDeclaredGraphqlName = (
  type: TSType,
  typeNode: TSTypeNode | undefined,
  reader: TsOutputReader,
  depth = 0,
): DeclaredGraphqlName | undefined => {
  if (depth > 20 || (type.flags & reader.ts.TypeFlags.TypeParameter) !== 0) return undefined;
  return readEnumName(type, reader) ?? readDeclaredNameWithAlias(type, typeNode, reader, depth);
};

export type UnnamedMemberDescriptor = {
  readonly declaredName: string | undefined;
  readonly baseName: string | undefined;
  readonly fields: readonly string[];
  readonly literals: UnionMemberLiterals;
};

const sortedLiterals = (member: UnnamedMemberDescriptor) =>
  Object.entries(member.literals)
    .toSorted(([a], [b]) => compareCodeUnits(a, b))
    .map(([key, values]): readonly [string, readonly string[]] => [
      key,
      values.map((value) => JSON.stringify(value)).toSorted(compareCodeUnits),
    ]);

const discriminantSuffix = (
  member: UnnamedMemberDescriptor,
  others: readonly UnnamedMemberDescriptor[],
): string | undefined => {
  const entries = sortedLiterals(member);
  const distinguishing = entries.filter(([key, values]) =>
    others.some((other) => {
      const otherValues = other.literals[key];
      if (!otherValues || otherValues.length !== values.length) return true;
      return otherValues.some((value) => !values.includes(JSON.stringify(value)));
    }),
  );
  const chosen = distinguishing.length > 0 ? distinguishing : entries;
  if (chosen.length === 0) return undefined;
  return chosen
    .map(([key, values]) => `${toPascalCase(key)}${values.map(toPascalCase).join('Or')}`)
    .join('');
};

const uniqueFieldSuffix = (
  member: UnnamedMemberDescriptor,
  others: readonly UnnamedMemberDescriptor[],
): string => {
  const sorted = [...member.fields].toSorted(compareCodeUnits);
  const unique = sorted.filter((field) => !others.every((other) => other.fields.includes(field)));
  const chosen = unique.length > 0 ? unique : sorted;
  return chosen.length > 0 ? chosen.map(toPascalCase).join('') : 'Member';
};

const nameUnnamedUnionMember = (
  unionName: string,
  member: UnnamedMemberDescriptor,
  allMembers: readonly UnnamedMemberDescriptor[],
): string => {
  const others = allMembers.filter((candidate) => candidate !== member);
  if (member.baseName) {
    const baseShared = others.some((other) => other.baseName === member.baseName);
    if (!baseShared) return toGraphqlTypeName(`${unionName}_${member.baseName}`);
    const extra = discriminantSuffix(member, others) ?? uniqueFieldSuffix(member, others);
    return toGraphqlTypeName(`${unionName}_${member.baseName}_${extra}`);
  }
  const suffix = discriminantSuffix(member, others) ?? uniqueFieldSuffix(member, others);
  return toGraphqlTypeName(`${unionName}_${suffix}`);
};

export const nameUnionMembers = (
  unionName: string,
  members: readonly UnnamedMemberDescriptor[],
): readonly string[] => {
  const preferred = members.map(
    (member) => member.declaredName ?? nameUnnamedUnionMember(unionName, member, members),
  );
  const used = new Set(preferred);
  const unnamed = members.flatMap((member, index) => {
    const name = preferred[index];
    if (member.declaredName || name === undefined) return [];
    return [
      { index, name, key: JSON.stringify([sortedLiterals(member), member.fields.toSorted()]) },
    ];
  });
  const claimed = new Set(members.flatMap((member) => member.declaredName ?? []));
  for (const { name, index } of unnamed.toSorted((a, b) => compareCodeUnits(a.key, b.key))) {
    if (!claimed.has(name)) {
      claimed.add(name);
      continue;
    }
    let suffix = 2;
    while (used.has(`${name}${suffix}`)) suffix++;
    const distinct = `${name}${suffix}`;
    preferred[index] = distinct;
    used.add(distinct);
  }
  return preferred;
};
