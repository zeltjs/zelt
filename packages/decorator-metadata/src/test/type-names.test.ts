import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';

import type { LinkedMethodInfo, LinkedTypeInfo, TypeName } from '../inspect/index';
import { getLinkedTypeMetadata, getOrCreateProgram } from '../inspect/index';
import { InheritedNames, TypeNames } from './fixtures/type-names';

const fixture = resolve(__dirname, 'fixtures/type-names.ts');
const tsconfig = resolve(__dirname, '../../tsconfig.json');

let methods: readonly LinkedMethodInfo[] = [];
let inherited: readonly LinkedMethodInfo[] = [];

const methodOf = (name: string, from = methods): LinkedMethodInfo => {
  const method = from.find((m) => m.name === name);
  if (!method) throw new Error(`Missing method ${name}`);
  return method;
};

const awaited = (type: LinkedTypeInfo): LinkedTypeInfo =>
  type.kind === 'promise' ? type.inner : type;

const returnTypeOf = (name: string): LinkedTypeInfo => awaited(methodOf(name).returnType);

const nameOf = (type: LinkedTypeInfo | undefined): TypeName | undefined =>
  type?.kind === 'object' || type?.kind === 'union' || type?.kind === 'reference'
    ? type.name
    : undefined;

const isNullish = (type: LinkedTypeInfo): boolean =>
  type.kind === 'primitive' && (type.type === 'null' || type.type === 'undefined');

// The declared part of a nullable type: `Outcome` in `Outcome | null`.
const declared = (type: LinkedTypeInfo | undefined): LinkedTypeInfo | undefined => {
  if (type?.kind !== 'union' || type.name) return type;
  const members = type.types.filter((member) => !isNullish(member));
  return members.length === 1 ? members[0] : type;
};

const spell = (type: LinkedTypeInfo | undefined): string =>
  nameOf(declared(type))?.text ?? type?.kind ?? 'missing';

const membersOf = (type: LinkedTypeInfo | undefined): readonly string[] => {
  const union = declared(type);
  return union?.kind === 'union' ? union.types.map(spell).toSorted() : [];
};

const propertyOf = (type: LinkedTypeInfo, name: string): LinkedTypeInfo | undefined =>
  type.kind === 'object' ? type.properties.find((p) => p.name === name)?.type : undefined;

describe('type names in linked type metadata', () => {
  beforeAll(async () => {
    const program = await getOrCreateProgram(tsconfig);
    if (!program.isOk()) throw new Error(program.error.message);
    const result = getLinkedTypeMetadata(TypeNames, program.value);
    if (!result.isOk()) throw new Error(result.error.message);
    methods = result.value.methods;
    const inheritedResult = getLinkedTypeMetadata(InheritedNames, program.value);
    if (!inheritedResult.isOk()) throw new Error(inheritedResult.error.message);
    inherited = inheritedResult.value.methods;
  });

  it('names a generic union and its members with their type arguments', () => {
    const type = returnTypeOf('generic');
    expect(spell(type)).toBe('Outcome<User, AppError>');
    expect(membersOf(type)).toEqual(['Failure<AppError>', 'Success<User>']);
  });

  it.each([
    ['a nullable return', 'nullable'],
    ['a nullable type inside a Promise', 'promised'],
  ])('keeps the union name through %s', (_label, method) => {
    const type = returnTypeOf(method);
    expect(spell(type)).toBe('Outcome<User, AppError>');
    expect(type.kind === 'union' && type.types.some(isNullish)).toBe(true);
  });

  it('keeps a Promise in the return type, also behind an alias of Promise', () => {
    expect(methodOf('promised').returnType.kind).toBe('promise');
    expect(methodOf('promiseAlias').returnType).toEqual({
      kind: 'promise',
      inner: methodOf('generic').returnType,
    });
  });

  it('reports the alias the checker reports for a renaming alias', () => {
    const type = returnTypeOf('renamed');
    expect(spell(type)).toBe('Renamed');
    expect(membersOf(type)).toEqual(['Failure<AppError>', 'Success<User>']);
  });

  it('keeps a type argument name through optional and nullable properties', () => {
    const type = returnTypeOf('holder');
    expect(spell(type)).toBe('Holder<Outcome<User, AppError>>');
    expect(spell(propertyOf(type, 'optional'))).toBe('Outcome<User, AppError>');
    expect(spell(propertyOf(type, 'nullable'))).toBe('Outcome<User, AppError>');
  });

  it('keeps the name on array items', () => {
    const type = returnTypeOf('list');
    expect(type.kind === 'array' ? spell(type.items) : type.kind).toBe('Outcome<User, AppError>');
  });

  it.each([
    ['an interface', 'interfaceBox', 'IBox<User>'],
    ['a class', 'classBox', 'CBox<User>'],
  ])('names %s by its declared type parameters only', (_label, method, expected) => {
    const type = returnTypeOf(method);
    expect(spell(type)).toBe(expected);
    expect(nameOf(type)?.typeArguments.map((argument) => argument.text)).toEqual(['User']);
  });

  it('leaves an inline object unnamed and locates its property declarations', () => {
    const type = returnTypeOf('inline');
    expect(nameOf(type)).toBeUndefined();
    expect(spell(propertyOf(type, 'user'))).toBe('User');
    expect(type.kind === 'object' ? type.properties.map((p) => p.source?.fileName) : []).toEqual([
      fixture,
    ]);
  });

  it('gives same-named types from different modules different identities', () => {
    const tuple = returnTypeOf('sameName');
    const [local, other] = [nameOf(propertyOf(tuple, '0')), nameOf(propertyOf(tuple, '1'))];
    expect([local?.name, other?.name]).toEqual(['User', 'User']);
    expect(local?.declaration).toMatch(/type-names\.ts:\d+:\d+$/);
    expect(other?.declaration).toMatch(/type-names-other\.ts:\d+:\d+$/);
    expect(local?.identity).not.toBe(other?.identity);
  });

  it('closes a recursive type with a reference to it', () => {
    const type = returnTypeOf('recursive');
    expect(spell(type)).toBe('Tree');
    expect(JSON.stringify(type)).toContain(
      JSON.stringify({ kind: 'reference', name: nameOf(type) }),
    );
    expect(JSON.stringify(type)).not.toContain('"kind":"unknown"');
  });
});

describe('method declarations in linked type metadata', () => {
  it.each([
    ['an annotated method', () => methodOf('generic'), true],
    ['a method whose return type is inferred', () => methodOf('inferred'), false],
    ['an inherited method', () => methodOf('inherited', inherited), true],
    [
      'an inherited method that returns a type parameter of its class',
      () => methodOf('inheritedGeneric', inherited),
      false,
    ],
  ])('locates %s and says whether its annotation states the return type', (_l, read, annotated) => {
    const method = read();
    expect(method.declaration?.fileName).toBe(fixture);
    expect(method.returnAnnotated).toBe(annotated);
  });

  it('resolves an inherited generic signature against the subclass', () => {
    const method = methodOf('inheritedGeneric', inherited);
    expect(spell(method.returnType)).toBe('User');
    expect(spell(method.params[0]?.type)).toBe('User');
  });
});
