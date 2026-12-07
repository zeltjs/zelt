import type { Position } from './position.lib';

export type { Position };

export type PrimitiveType = 'string' | 'number' | 'boolean' | 'null' | 'undefined';

export type PrimitiveTypeInfo = { kind: 'primitive'; readonly type: PrimitiveType };

export type LiteralTypeInfo = { kind: 'literal'; readonly value: string | number | boolean };

export type TypeInfo =
  | PrimitiveTypeInfo
  | LiteralTypeInfo
  | {
      kind: 'named';
      readonly name: string;
      readonly module: string;
      readonly isExported: boolean;
    }
  | { kind: 'array'; readonly items: TypeInfo }
  | { kind: 'object'; readonly properties: readonly TypedPropertyInfo[] }
  | { kind: 'union'; readonly types: readonly TypeInfo[] }
  | { kind: 'promise'; readonly inner: TypeInfo }
  | { kind: 'unknown' }
  | { kind: 'ref'; readonly name: string };

export type TypedPropertyInfo = {
  readonly name: string;
  readonly type: TypeInfo;
  readonly optional: boolean;
};

export type ParamInfo = {
  readonly name: string;
  readonly type: TypeInfo;
  readonly pos: Position | undefined;
};

export type MethodInfo = {
  readonly name: string | symbol;
  readonly pos: Position | undefined;
  readonly props: readonly object[];
  readonly params: readonly ParamInfo[];
  readonly returnType: TypeInfo;
};

export type PropertyInfo = {
  readonly name: string | symbol;
  readonly pos: Position | undefined;
  readonly props: readonly object[];
  readonly type: TypeInfo;
  readonly optional: boolean;
};

export type ClassMetadata = {
  readonly name: string;
  readonly pos: Position | undefined;
  readonly props: readonly object[];
  readonly methods: readonly MethodInfo[];
  readonly properties: readonly PropertyInfo[];
};

/**
 * A type whose declared types are each expanded once. The first occurrence of a declared object
 * or union within one extraction carries its definition; every later occurrence, a recursive one
 * included, is a `reference` to it.
 */
export type LinkedTypeInfo =
  | PrimitiveTypeInfo
  | LiteralTypeInfo
  | { kind: 'array'; readonly items: LinkedTypeInfo }
  | { kind: 'promise'; readonly inner: LinkedTypeInfo }
  | {
      kind: 'object';
      readonly properties: readonly LinkedPropertyInfo[];
      readonly name?: TypeName;
    }
  | {
      kind: 'union';
      readonly types: readonly LinkedTypeInfo[];
      /** Present on a declared union, whose `types` then hold no null or undefined. */
      readonly name?: TypeName;
    }
  | { kind: 'reference'; readonly name: TypeName }
  | OpaqueTypeInfo
  | { kind: 'typeParameter'; readonly name: string }
  /** A list of itself, or a generic type that keeps instantiating itself with new type arguments. */
  | { kind: 'unbounded'; readonly text: string }
  | { kind: 'unknown' };

/**
 * What the caller of the extraction says about a type it claims: its own `tag` for the type, or
 * the `problem` that keeps it from saying what the type stands for. A reader may give one tag to
 * several types; `variant` then says which of them the claimed type is, so that the caller finds
 * its own record of the type again from the metadata alone.
 */
export type OpaqueTypeClaim =
  | { readonly tag: string; readonly variant: number }
  | { readonly problem: string };

/**
 * A type the caller of the extraction claimed with an `OpaqueTypeReader`. It is not read any
 * further, and carries what the reader returned for it.
 */
export type OpaqueTypeInfo = { kind: 'opaque' } & OpaqueTypeClaim;

/**
 * Decides, from the checker's own type, whether a type stands for something only the caller
 * knows, and returns the caller's claim on it. Asked before a type is read as anything else, and
 * for a union on the union without null and undefined before its members. Never asked about a
 * primitive, a literal or a type parameter, alone or in a union: a mark makes a type an
 * intersection, so those carry none. Extraction only
 * records the claim: a type is read wherever it is written, so a reader reports a type it cannot
 * make sense of as a `problem` for whoever uses the type, and does not throw.
 */
export type OpaqueTypeReader = (type: import('typescript').Type) => OpaqueTypeClaim | undefined;

/** A declared type as the checker resolved it. */
export type TypeName = {
  readonly name: string;
  /**
   * Opaque. Equal for two types exactly when the checker resolved them to the same declaration
   * with the same type arguments. Compare it for equality or show it; never take it apart.
   */
  readonly identity: string;
  /** Where the type is declared, as `file:line:column`, for messages. */
  readonly declaration: string;
  /** The type as the checker spells it, such as `Page<User>`, for messages. */
  readonly text: string;
  readonly typeArguments: readonly TypeArgument[];
};

/** A type argument described far enough to name it, never a definition. */
export type TypeArgument = { readonly text: string } & (
  | PrimitiveTypeInfo
  | LiteralTypeInfo
  | { kind: 'array'; readonly items: TypeArgument }
  | { kind: 'union'; readonly types: readonly TypeArgument[] }
  | { kind: 'reference'; readonly name: TypeName }
  | OpaqueTypeInfo
  | { kind: 'typeParameter' }
  | { kind: 'other' }
);

export type LinkedPropertyInfo = {
  readonly name: string;
  readonly type: LinkedTypeInfo;
  readonly optional: boolean;
  /** A getter, setter or auto-accessor lives on the prototype, so an instance does not own it. */
  readonly accessor: boolean;
};

export type LinkedParamInfo = {
  readonly name: string;
  readonly type: LinkedTypeInfo;
  readonly pos: Position | undefined;
};

export type LinkedMethodInfo = {
  readonly name: string | symbol;
  readonly pos: Position | undefined;
  readonly props: readonly object[];
  readonly params: readonly LinkedParamInfo[];
  /** The return type as declared, so a Promise is still a `promise`. */
  readonly returnType: LinkedTypeInfo;
};

export type LinkedClassMetadata = {
  readonly name: string;
  readonly pos: Position | undefined;
  readonly props: readonly object[];
  readonly methods: readonly LinkedMethodInfo[];
};

export type InspectErrorCode =
  | 'NO_METADATA'
  | 'SOURCE_NOT_FOUND'
  | 'POSITION_INVALID'
  | 'TSCONFIG_ERROR'
  | 'EXPORT_NOT_FOUND'
  | 'MODULE_LOAD_FAILED'
  | 'DECLARATION_NOT_FOUND';

/**
 * 実クラスと静的なソース参照を相互変換するための識別子。
 * filePath はそのまま dynamic import できる解決済みパスであること
 * (= ClassSource は「import 可能」を不変条件とする)。
 */
export type ClassSource = {
  readonly filePath: string;
  readonly exportName: string;
};

export type SourceContext = {
  readonly applicationRoot?: string;
  /** Use the same loader/cache that produced the inspected class. */
  readonly loadModule?: (filePath: string) => Promise<unknown>;
};

/**
 * getDependencySources の 1 依存分の結果。
 * kind: 'class' の source は「実クラス経由で正準化済み」の ClassSource
 * (同一クラスなら root 由来でも依存由来でも必ず同じ値になる)。
 */
export type DependencySource =
  | {
      kind: 'class';
      readonly localName: string;
      readonly source: ClassSource;
      readonly line: number;
    }
  | { kind: 'unresolved'; readonly localName: string; readonly reason: string };

export type InspectError = {
  readonly code: InspectErrorCode;
  readonly message: string;
};

export type ExpandStrategy = 'exported-only' | 'all-named' | 'always';

export type InspectOptions = {
  readonly tsconfig?: string;
  readonly expandStrategy?: ExpandStrategy;
};

// --- getDependencies types ---

export type GetDependenciesOptions = SourceContext & {
  readonly tsconfig?: string;
};

export type DependencyInfo = {
  readonly className: string;
  readonly sourceFile: string;
  readonly moduleSpecifier: string;
  readonly hasConfigDecorator: boolean;
  readonly decorators: readonly string[];
};
