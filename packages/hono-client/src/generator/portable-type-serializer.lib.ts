import type { AllowedExportMatch, AllowedExternalSymbolHit } from './portable-external-symbol.lib';
import { buildUserExportIndex, matchAllowedExternalSymbol } from './portable-external-symbol.lib';
import { DEFAULT_ALLOWED_EXTERNAL_PACKAGES } from './portable-import-policy.lib';

type TypeScriptModule = typeof import('typescript');
type TSNode = import('typescript').Node;
type TSProgram = import('typescript').Program;
type TSSignature = import('typescript').Signature;
type TSSymbol = import('typescript').Symbol;
type TSTupleType = import('typescript').TupleType;
type TSType = import('typescript').Type;
type TSTypeChecker = import('typescript').TypeChecker;

export type SerializePortableTypeContext = {
  readonly checker: TSTypeChecker;
  readonly program: TSProgram;
  readonly anchorNode: TSNode;
  readonly ts: TypeScriptModule;
  readonly allowedPackages?: readonly string[];
};

export type SerializeTypeResult =
  | { ok: true; readonly value: string }
  | { ok: false; readonly message: string };

type TypeWithReferenceFields = TSType & {
  readonly target?: TSTupleType;
  readonly typeArguments?: readonly TSType[];
};

type InternalSerializeState = {
  readonly context: SerializePortableTypeContext;
  readonly userExportIndex: ReadonlyMap<TSSymbol, AllowedExportMatch>;
  readonly seen: ReadonlySet<TSType>;
};

const VALID_IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/;

const isSymbolProperty = (prop: TSSymbol): boolean => String(prop.escapedName).startsWith('__@');

const formatPropertyKey = (name: string): string =>
  VALID_IDENTIFIER_PATTERN.test(name) ? name : JSON.stringify(name);

const hasFlag = (flags: number, mask: number): boolean => (flags & mask) !== 0;

const isPureFunctionType = (type: TSType, context: SerializePortableTypeContext): boolean =>
  hasFlag(type.flags, context.ts.TypeFlags.Object) &&
  type.getCallSignatures().length > 0 &&
  context.checker.getPropertiesOfType(type).length === 0 &&
  context.checker.getIndexInfosOfType(type).length === 0;

const wrapIf = (text: string, shouldWrap: boolean): string => (shouldWrap ? `(${text})` : text);

const serializeSimpleFlag = (type: TSType, ts: TypeScriptModule): string | undefined => {
  const f = ts.TypeFlags;
  const entries: readonly (readonly [number, string])[] = [
    [f.Any, 'any'],
    [f.Unknown, 'unknown'],
    [f.Never, 'never'],
    [f.Void, 'void'],
    [f.Undefined, 'undefined'],
    [f.Null, 'null'],
    [f.Boolean, 'boolean'],
    [f.String, 'string'],
    [f.Number, 'number'],
    [f.BigInt, 'bigint'],
    [f.ESSymbolLike, 'symbol'],
  ];
  return entries.find(([mask]) => hasFlag(type.flags, mask))?.[1];
};

const serializeBigIntLiteral = (type: TSType): string | undefined => {
  if (!type.isLiteral() || typeof type.value !== 'object') return undefined;
  const prefix = type.value.negative ? '-' : '';
  return `${prefix}${type.value.base10Value}n`;
};

const serializeLiteralType = (
  type: TSType,
  context: SerializePortableTypeContext,
): string | undefined => {
  const { ts, checker, anchorNode } = context;
  if (hasFlag(type.flags, ts.TypeFlags.BooleanLiteral)) {
    return checker.typeToString(type, anchorNode);
  }
  if (type.isStringLiteral()) return JSON.stringify(type.value);
  if (type.isNumberLiteral()) return String(type.value);
  const bigIntLiteral = serializeBigIntLiteral(type);
  if (bigIntLiteral) return bigIntLiteral;
  if (hasFlag(type.flags, ts.TypeFlags.TemplateLiteral | ts.TypeFlags.StringMapping)) {
    return checker.typeToString(type, anchorNode, ts.TypeFormatFlags.NoTruncation);
  }
  return undefined;
};

const matchExternalHit = (
  type: TSType,
  state: InternalSerializeState,
): AllowedExternalSymbolHit | undefined =>
  matchAllowedExternalSymbol(type, state.userExportIndex, state.context);

const serializeAllowedExternalHit = (
  type: TSType,
  hit: AllowedExternalSymbolHit,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const base = `import('${hit.match.specifier}').${hit.match.exportName}`;
  if (hit.typeArguments.length === 0) return { ok: true, value: base };

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const renderedArgs: string[] = [];
  for (const arg of hit.typeArguments) {
    const result = serializeTypeInternal(arg, { ...state, seen: nextSeen });
    if (!result.ok) return result;
    renderedArgs.push(result.value);
  }
  return { ok: true, value: `${base}<${renderedArgs.join(', ')}>` };
};

const needsParensInArray = (type: TSType, state: InternalSerializeState): boolean => {
  if (hasFlag(type.flags, state.context.ts.TypeFlags.Boolean)) return false;
  if (matchExternalHit(type, state)) return false;
  if (type.isUnion() || type.isIntersection()) return true;
  return isPureFunctionType(type, state.context);
};

const needsParensInIntersection = (type: TSType, state: InternalSerializeState): boolean => {
  if (hasFlag(type.flags, state.context.ts.TypeFlags.Boolean)) return false;
  if (matchExternalHit(type, state)) return false;
  if (type.isUnion()) return true;
  return isPureFunctionType(type, state.context);
};

const isDefaultLibraryGlobalType = (type: TSType, state: InternalSerializeState): boolean => {
  if (!type.isClassOrInterface()) return false;
  const symbol = type.getSymbol();
  if (!symbol) return false;
  if (symbol.name === 'Object' || symbol.name === 'Function') return false;
  const declarations = symbol.declarations;
  if (!declarations || declarations.length === 0) return false;
  return declarations.every((decl) =>
    state.context.program.isSourceFileDefaultLibrary(decl.getSourceFile()),
  );
};

const serializeDefaultLibraryType = (
  type: TSType,
  state: InternalSerializeState,
): SerializeTypeResult | undefined => {
  if (!isDefaultLibraryGlobalType(type, state)) return undefined;
  const symbol = type.getSymbol();
  if (!symbol) return undefined;

  const typeRef: TypeWithReferenceFields = type;
  const typeArgs = typeRef.typeArguments;
  if (!typeArgs || typeArgs.length === 0) {
    return { ok: true, value: symbol.name };
  }

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const renderedArgs: string[] = [];
  for (const arg of typeArgs) {
    const result = serializeTypeInternal(arg, { ...state, seen: nextSeen });
    if (!result.ok) return result;
    renderedArgs.push(result.value);
  }
  return { ok: true, value: `${symbol.name}<${renderedArgs.join(', ')}>` };
};

// Symbol-only objects (e.g. valibot Brand/Flavor, custom unique-symbol brands) carry no JSON data.
const isBrandOnlyObjectType = (type: TSType, context: SerializePortableTypeContext): boolean => {
  const { ts, checker } = context;
  if (!hasFlag(type.flags, ts.TypeFlags.Object)) return false;
  if (type.getCallSignatures().length > 0) return false;
  if (type.getConstructSignatures().length > 0) return false;
  if (checker.getIndexInfosOfType(type).length > 0) return false;

  const props = checker.getPropertiesOfType(type);
  if (props.length === 0) return false;
  return props.every(isSymbolProperty);
};

const isStrippableBrandMember = (type: TSType, state: InternalSerializeState): boolean => {
  if (matchExternalHit(type, state)) return false;
  return isBrandOnlyObjectType(type, state.context);
};

const collapseBooleanLiterals = (parts: readonly string[]): readonly string[] => {
  const hasTrue = parts.includes('true');
  const hasFalse = parts.includes('false');
  if (!hasTrue || !hasFalse) return parts;

  const collapsed: string[] = [];
  let insertedBoolean = false;
  for (const part of parts) {
    if (part === 'true' || part === 'false') {
      if (!insertedBoolean) {
        collapsed.push('boolean');
        insertedBoolean = true;
      }
      continue;
    }
    collapsed.push(part);
  }
  return collapsed;
};

const serializeUnionType = (
  type: import('typescript').UnionType,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const parts: string[] = [];
  for (const member of type.types) {
    const result = serializeTypeInternal(member, { ...state, seen: nextSeen });
    if (!result.ok) return result;
    if (!parts.includes(result.value)) parts.push(result.value);
  }
  const normalized = collapseBooleanLiterals(parts);
  return { ok: true, value: normalized.join(' | ') };
};

const serializeIntersectionType = (
  type: import('typescript').IntersectionType,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const keptMembers = type.types.filter((member) => !isStrippableBrandMember(member, state));
  if (keptMembers.length === 0) return { ok: true, value: '{}' };

  const parts: string[] = [];
  for (const member of keptMembers) {
    const result = serializeTypeInternal(member, { ...state, seen: nextSeen });
    if (!result.ok) return result;
    const text =
      keptMembers.length > 1
        ? wrapIf(result.value, needsParensInIntersection(member, state))
        : result.value;
    if (!parts.includes(text)) parts.push(text);
  }
  return { ok: true, value: parts.join(' & ') };
};

const formatTupleElement = (
  elementText: string,
  elementType: TSType,
  elementFlag: number,
  state: InternalSerializeState,
): string => {
  const { ts } = state.context;
  if (hasFlag(elementFlag, ts.ElementFlags.Rest)) {
    return `...${wrapIf(elementText, needsParensInArray(elementType, state))}[]`;
  }
  if (hasFlag(elementFlag, ts.ElementFlags.Variadic)) {
    return `...${elementText}`;
  }
  if (hasFlag(elementFlag, ts.ElementFlags.Optional)) {
    return `${wrapIf(elementText, needsParensInArray(elementType, state))}?`;
  }
  return elementText;
};

const serializeTupleElements = (
  elements: readonly TSType[],
  elementFlags: readonly number[],
  state: InternalSerializeState,
): { ok: true; readonly values: string[] } | { ok: false; readonly message: string } => {
  const values: string[] = [];
  for (const [index, elementType] of elements.entries()) {
    const result = serializeTypeInternal(elementType, state);
    if (!result.ok) return result;
    const elementFlag = elementFlags[index] ?? state.context.ts.ElementFlags.Required;
    values.push(formatTupleElement(result.value, elementType, elementFlag, state));
  }
  return { ok: true, values };
};

const serializeTupleType = (type: TSType, state: InternalSerializeState): SerializeTypeResult => {
  const typeRef: TypeWithReferenceFields = type;
  const target = typeRef.target;
  const nextSeen = new Set(state.seen);
  nextSeen.add(type);

  const rendered = serializeTupleElements(typeRef.typeArguments ?? [], target?.elementFlags ?? [], {
    ...state,
    seen: nextSeen,
  });
  if (!rendered.ok) return rendered;

  const prefix = target?.readonly ? 'readonly ' : '';
  return { ok: true, value: `${prefix}[${rendered.values.join(', ')}]` };
};

const serializeArrayType = (type: TSType, state: InternalSerializeState): SerializeTypeResult => {
  const elementType = type.getNumberIndexType();
  if (!elementType) return { ok: true, value: 'unknown[]' };

  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const rendered = serializeTypeInternal(elementType, { ...state, seen: nextSeen });
  if (!rendered.ok) return rendered;

  const isReadonly = type.getSymbol()?.name === 'ReadonlyArray';
  const body = `${wrapIf(rendered.value, needsParensInArray(elementType, state))}[]`;
  return { ok: true, value: isReadonly ? `readonly ${body}` : body };
};

const hasReadonlyKeyword = (
  declarations: readonly import('typescript').Declaration[],
  ts: TypeScriptModule,
): boolean =>
  declarations.some(
    (decl) =>
      ts.canHaveModifiers(decl) &&
      ts.getModifiers(decl)?.some((mod) => mod.kind === ts.SyntaxKind.ReadonlyKeyword),
  );

const hasReadonlyModifier = (prop: TSSymbol, ts: TypeScriptModule): boolean => {
  const declarations = prop.declarations;
  if (!declarations || declarations.length === 0) return false;
  if (hasReadonlyKeyword(declarations, ts)) return true;

  const hasGetter = declarations.some((decl) => ts.isGetAccessorDeclaration(decl));
  const hasSetter = declarations.some((decl) => ts.isSetAccessorDeclaration(decl));
  return hasGetter && !hasSetter;
};

const serializeSignature = (
  signature: TSSignature,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const { checker, anchorNode, ts } = state.context;
  const params: string[] = [];
  for (const param of signature.getParameters()) {
    const paramType = checker.getTypeOfSymbolAtLocation(param, anchorNode);
    const rendered = serializeTypeInternal(paramType, state);
    if (!rendered.ok) return rendered;
    const optional = hasFlag(param.flags, ts.SymbolFlags.Optional) ? '?' : '';
    params.push(`${param.name}${optional}: ${rendered.value}`);
  }
  const returnResult = serializeTypeInternal(signature.getReturnType(), state);
  if (!returnResult.ok) return returnResult;
  return { ok: true, value: `(${params.join(', ')}) => ${returnResult.value}` };
};

const serializeObjectProperties = (
  type: TSType,
  state: InternalSerializeState,
): { ok: true; readonly members: string[] } | { ok: false; readonly message: string } => {
  const { checker, anchorNode, ts } = state.context;
  const members: string[] = [];
  for (const prop of checker.getPropertiesOfType(type)) {
    if (isSymbolProperty(prop)) continue;
    const propType = checker.getTypeOfSymbolAtLocation(prop, anchorNode);
    const rendered = serializeTypeInternal(propType, state);
    if (!rendered.ok) return rendered;

    const readonlyPrefix = hasReadonlyModifier(prop, ts) ? 'readonly ' : '';
    const optionalMark = hasFlag(prop.flags, ts.SymbolFlags.Optional) ? '?' : '';
    members.push(
      `${readonlyPrefix}${formatPropertyKey(prop.name)}${optionalMark}: ${rendered.value};`,
    );
  }
  return { ok: true, members };
};

const serializeIndexSignatures = (
  type: TSType,
  state: InternalSerializeState,
): { ok: true; readonly members: string[] } | { ok: false; readonly message: string } => {
  const { checker } = state.context;
  const members: string[] = [];
  for (const info of checker.getIndexInfosOfType(type)) {
    const keyResult = serializeTypeInternal(info.keyType, state);
    if (!keyResult.ok) return keyResult;
    if (keyResult.value === 'symbol') continue;
    const valueResult = serializeTypeInternal(info.type, state);
    if (!valueResult.ok) return valueResult;

    const readonlyPrefix = info.isReadonly ? 'readonly ' : '';
    members.push(`${readonlyPrefix}[key: ${keyResult.value}]: ${valueResult.value};`);
  }
  return { ok: true, members };
};

const isEmptyNeverRecord = (type: TSType, ts: TypeScriptModule): boolean => {
  if (type.aliasSymbol?.name !== 'Record') return false;
  const args = type.aliasTypeArguments;
  if (args?.length !== 2) return false;
  return args.every((arg) => hasFlag(arg.flags, ts.TypeFlags.Never));
};

const serializeObjectType = (type: TSType, state: InternalSerializeState): SerializeTypeResult => {
  const { ts } = state.context;
  const nextSeen = new Set(state.seen);
  nextSeen.add(type);
  const childState: InternalSerializeState = { ...state, seen: nextSeen };

  const propsResult = serializeObjectProperties(type, childState);
  if (!propsResult.ok) return propsResult;
  const indexResult = serializeIndexSignatures(type, childState);
  if (!indexResult.ok) return indexResult;

  const members = [...indexResult.members, ...propsResult.members];
  if (members.length === 0) {
    const calls = type.getCallSignatures();
    if (calls.length === 1 && calls[0]) return serializeSignature(calls[0], childState);
    if (isEmptyNeverRecord(type, ts)) return { ok: true, value: 'Record<never, never>' };
    return { ok: true, value: '{}' };
  }

  return { ok: true, value: `{ ${members.join(' ')} }` };
};

const describeTypeCycle = (type: TSType, checker: TSTypeChecker): string => {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const declaration = symbol?.declarations?.[0];
  if (symbol && declaration) {
    return `${declaration.getSourceFile().fileName}#${symbol.name}`;
  }
  return checker.typeToString(type);
};

const serializeLeafType = (type: TSType, state: InternalSerializeState): string | undefined =>
  serializeSimpleFlag(type, state.context.ts) ?? serializeLiteralType(type, state.context);

const serializeStructuredType = (
  type: TSType,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const { ts, checker } = state.context;
  if (type.isUnion()) return serializeUnionType(type, state);
  if (type.isIntersection()) return serializeIntersectionType(type, state);
  if (checker.isTupleType(type)) return serializeTupleType(type, state);
  if (checker.isArrayType(type)) return serializeArrayType(type, state);

  const builtIn = serializeDefaultLibraryType(type, state);
  if (builtIn) return builtIn;
  if (hasFlag(type.flags, ts.TypeFlags.Object)) return serializeObjectType(type, state);

  return {
    ok: true,
    value: checker.typeToString(type, state.context.anchorNode, ts.TypeFormatFlags.NoTruncation),
  };
};

const serializeTypeInternal = (
  type: TSType,
  state: InternalSerializeState,
): SerializeTypeResult => {
  const leaf = serializeLeafType(type, state);
  if (leaf) return { ok: true, value: leaf };

  if (state.seen.has(type)) {
    return {
      ok: false,
      message: `Recursive type reference is not supported: ${describeTypeCycle(type, state.context.checker)}`,
    };
  }

  const externalHit = matchExternalHit(type, state);
  if (externalHit) return serializeAllowedExternalHit(type, externalHit, state);

  return serializeStructuredType(type, state);
};

export const serializePortableType = (
  type: TSType,
  context: SerializePortableTypeContext,
): SerializeTypeResult => {
  const allowedPackages = context.allowedPackages ?? DEFAULT_ALLOWED_EXTERNAL_PACKAGES;
  return serializeTypeInternal(type, {
    context,
    userExportIndex: buildUserExportIndex(allowedPackages, context),
    seen: new Set(),
  });
};
