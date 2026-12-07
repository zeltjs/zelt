import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { inspectSubject } from '../test/fixtures/in-memory-program';
import type { LinkedPropertyInfo, LinkedTypeInfo, TypeName } from './inspect.types';
import { createLinkedTypeExtractor } from './linked-type-extractor.lib';

// `subject.ts` holds the declarations and one function whose return type is extracted.
const extractReturn = (declarations: readonly string[]): LinkedTypeInfo => {
  const { checker, returnType } = inspectSubject({ 'subject.ts': declarations.join('\n') });
  return createLinkedTypeExtractor(ts, checker).extractType(returnType);
};

const extract = (declarations: readonly string[], returns: string) =>
  extractReturn([...declarations, `export declare function subject(): ${returns};`]);

const nameOf = (type: LinkedTypeInfo | undefined): TypeName | undefined =>
  type?.kind === 'object' || type?.kind === 'union' || type?.kind === 'reference'
    ? type.name
    : undefined;

const propertiesOf = (type: LinkedTypeInfo | undefined): readonly LinkedPropertyInfo[] =>
  type?.kind === 'object' ? type.properties : [];

const propertyOf = (type: LinkedTypeInfo | undefined, name: string): LinkedTypeInfo | undefined =>
  propertiesOf(type).find((property) => property.name === name)?.type;

const identitiesOf = (type: LinkedTypeInfo): readonly (string | undefined)[] =>
  propertiesOf(type).map((property) => nameOf(property.type)?.identity);

const withoutNullish = (type: LinkedTypeInfo | undefined): readonly LinkedTypeInfo[] =>
  type?.kind === 'union'
    ? type.types.filter(
        (member) =>
          !(member.kind === 'primitive' && (member.type === 'null' || member.type === 'undefined')),
      )
    : [];

const MODELS = [
  'type User = { readonly id: string; readonly name: string };',
  'type Post = { readonly id: string; readonly title: string };',
];

describe('declared type identity', () => {
  it('is equal for one instantiation reached twice', () => {
    const type = extract(
      [...MODELS, 'type Page<T> = { readonly items: readonly T[] };'],
      '{ a: Page<User>; b: Page<User> }',
    );
    const [first, second] = identitiesOf(type);
    expect(first).toBeDefined();
    expect(second).toBe(first);
  });

  it.each([
    ['different type arguments', 'type Box<T> = { value: T };', 'Box<User>', 'Box<Post>'],
    [
      'null and undefined in a type argument',
      'type Box<T> = { value: T };',
      'Box<string | null>',
      'Box<string | undefined>',
    ],
    [
      'a mutable and a readonly array type argument',
      'type Box<T> = { value: T };',
      'Box<string[]>',
      'Box<readonly string[]>',
    ],
    ['a literal and its primitive', 'type Box<T> = { value: T };', "Box<'a'>", 'Box<string>'],
    [
      'a conditional type that resolves differently',
      [
        'type Alpha = { alpha: string }; type Beta = { beta: string }; type Gamma = { gamma: string };',
        'type Choice<T> = (null extends T ? Alpha : Beta) | Gamma;',
      ].join('\n'),
      'Choice<string | null>',
      'Choice<string | undefined>',
    ],
  ])('differs for %s', (_label, declaration, left, right) => {
    const type = extract([...MODELS, declaration], `{ a: ${left}; b: ${right} }`);
    const [first, second] = identitiesOf(type);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
  });

  it('differs for same-named types whose array is the type argument', () => {
    const type = extract(
      [
        'namespace First { export type User = { readonly id: string; readonly name: string }; }',
        'namespace Second { export type User = { readonly id: string; readonly email: string }; }',
        'type Box<T> = { value: T };',
      ],
      '{ a: Box<First.User[]>; b: Box<Second.User[]> }',
    );
    const [first, second] = identitiesOf(type);
    const elementName = (property: string) => {
      const [argument] = nameOf(propertyOf(type, property))?.typeArguments ?? [];
      const element = argument?.kind === 'array' ? argument.items : undefined;
      return element?.kind === 'reference' ? element.name.name : undefined;
    };
    expect([elementName('a'), elementName('b')]).toEqual(['User', 'User']);
    expect(second).not.toBe(first);
  });

  it('differs for one alias declared in a generic function and used over two types', () => {
    const type = extractReturn([
      ...MODELS,
      'const wrap = <T,>(value: T) => { type Wrap = { value: T }; const wrapped: Wrap = { value }; return wrapped; };',
      'declare const user: User; declare const post: Post;',
      'export function subject() { return { a: wrap(user), b: wrap(post), c: wrap(user) }; }',
    ]);
    const [overUser, overPost, overUserAgain] = identitiesOf(type);
    expect(nameOf(propertyOf(type, 'a'))?.declaration).toBe(
      nameOf(propertyOf(type, 'b'))?.declaration,
    );
    expect(overPost).not.toBe(overUser);
    expect(overUserAgain).toBe(overUser);
  });

  it('stays short for local types of a generic function that share one another', () => {
    const levels = Array.from(
      { length: 12 },
      (_, index) =>
        `type L${index + 1} = { a: L${index}; b: L${index}; c: L${index}; d: L${index} };`,
    );
    const type = extractReturn([
      ...MODELS,
      `const build = <T,>(value: T) => { type L0 = { value: T }; ${levels.join(' ')} return null as unknown as L12; };`,
      'declare const user: User;',
      'export function subject() { return build(user); }',
    ]);
    expect(nameOf(type)?.identity.length).toBeLessThan(64);
  });

  it('is one identity for a mutually recursive local type reached twice', () => {
    const type = extractReturn([
      ...MODELS,
      'const link = <T,>(value: T) => { type Chain = { knot: Knot }; type Knot = { chain: Chain | null; value: T }; const knot: Knot = { chain: null, value }; const chain: Chain = { knot }; return { chain, knot }; };',
      'declare const user: User;',
      'export function subject() { return { chain: link(user).chain, knot: link(user).knot, again: link(user).chain }; }',
    ]);
    const [chain, knot, again] = identitiesOf(type);
    expect(again).toBe(chain);
    expect(knot).not.toBe(chain);
  });
});

describe('declared types are defined once', () => {
  it('defines the first occurrence and refers to it afterwards', () => {
    const type = extract(MODELS, '{ first: User; second: User; list: readonly User[] }');
    expect(propertyOf(type, 'first')?.kind).toBe('object');
    expect(propertyOf(type, 'second')).toEqual({
      kind: 'reference',
      name: nameOf(propertyOf(type, 'first')),
    });
    const list = propertyOf(type, 'list');
    expect(list?.kind === 'array' ? list.items.kind : list?.kind).toBe('reference');
  });

  it('starts over for every extraction', () => {
    const { checker, returnType } = inspectSubject({
      'subject.ts': [...MODELS, 'export declare function subject(): User;'].join('\n'),
    });
    const { extractType } = createLinkedTypeExtractor(ts, checker);
    expect(extractType(returnType).kind).toBe('object');
    expect(extractType(returnType).kind).toBe('object');
  });

  it('closes a recursive object type with a reference', () => {
    const type = extract(
      ['type Category = { readonly name: string; readonly children: readonly Category[] };'],
      'Category',
    );
    expect(propertyOf(type, 'children')).toEqual({
      kind: 'array',
      items: { kind: 'reference', name: nameOf(type) },
    });
  });

  it('closes a list of a recursive object type with a reference', () => {
    const list = extract(['type Category = { name: string; children: Category[] };'], 'Category[]');
    const category = list.kind === 'array' ? list.items : undefined;
    const children = propertyOf(category, 'children');
    expect(children?.kind === 'array' ? children.items.kind : children?.kind).toBe('reference');
  });

  it('stops a list of an object without a name that holds the list', () => {
    const list = extract(
      ['interface Holder { node: { value: string; children: Holder["node"][] } }'],
      'Holder["node"][]',
    );
    const node = list.kind === 'array' ? list.items : undefined;
    expect(propertyOf(node, 'children')?.kind).toBe('unbounded');
  });

  it('stops an object without a name that holds itself', () => {
    const node = extract(
      ['interface Holder { node: { value: string; next: Holder["node"] | null } }'],
      'Holder["node"]',
    );
    expect(withoutNullish(propertyOf(node, 'next')).map((member) => member.kind)).toEqual([
      'unbounded',
    ]);
  });

  it('stops a generic type that passes its type argument twice to itself', () => {
    let level = extract(
      ['type Two<A, B> = { l: A; r: B };', 'type Grow<T> = { next: Grow<Two<T, T>> };'],
      'Grow<string>',
    );
    while (level.kind === 'object') level = propertyOf(level, 'next') ?? { kind: 'unknown' };
    expect(level.kind).toBe('unbounded');
  });

  it('closes mutually recursive types with references', () => {
    const type = extract(
      [
        'type Leaf = { readonly leaf: string };',
        'type Branch = { readonly children: readonly Tree[] };',
        'type Tree = Leaf | Branch;',
      ],
      'Tree',
    );
    expect(nameOf(type)?.name).toBe('Tree');
    const branch = withoutNullish(type).find((member) => nameOf(member)?.name === 'Branch');
    const children = propertyOf(branch, 'children');
    expect(children?.kind === 'array' ? children.items : children).toEqual({
      kind: 'reference',
      name: nameOf(type),
    });
  });

  it('keeps a type argument as a reference, never a definition', () => {
    const type = extract([...MODELS, 'type Tagged<T> = { readonly tag: string };'], 'Tagged<User>');
    expect(nameOf(type)?.typeArguments).toEqual([
      { kind: 'reference', text: 'User', name: expect.objectContaining({ name: 'User' }) },
    ]);
    expect(JSON.stringify(type)).not.toContain('"properties":[{"name":"id"');
  });

  it('spells a union of literals out at every occurrence', () => {
    const type = extract(["type State = 'active' | 'disabled';"], '{ a: State; b: State | null }');
    expect(propertyOf(type, 'a')).toMatchObject({ kind: 'union', name: { name: 'State' } });
    const [named] = withoutNullish(propertyOf(type, 'b'));
    expect(named).toEqual(propertyOf(type, 'a'));
  });

  it('expands a long chain of distinct types to its end', () => {
    const chain = Array.from({ length: 40 }, (_unused, index) =>
      index === 39
        ? `type T${index} = { readonly end: string };`
        : `type T${index} = { readonly next: T${index + 1} };`,
    );
    const type = extract(chain, 'T0');
    const text = JSON.stringify(type);
    expect(text).toContain('"name":"end"');
    expect(text).not.toContain('"kind":"unknown"');
    expect(text).not.toContain('"kind":"unbounded"');
  });

  it('stops a generic that instantiates itself without end and names the type', () => {
    const type = extract(['type Deep<T> = { readonly next: Deep<T[]> };'], 'Deep<string>');
    const text = JSON.stringify(type);
    expect(text).toMatch(/"kind":"unbounded","text":"Deep<string(\[\])+>"/);
  });

  it('reads the types next to one that has no end in full', () => {
    const type = extract(
      [
        ...MODELS,
        'type Deep<T> = { readonly next: Deep<T[]> };',
        'type Holder = { readonly deep: Deep<string>; readonly user: User };',
      ],
      'Holder',
    );
    expect(propertiesOf(propertyOf(type, 'user')).map((property) => property.name)).toEqual([
      'id',
      'name',
    ]);
  });

  it('stops a list of itself', () => {
    const type = extract(['type Matrix = Matrix[];'], 'Matrix');
    expect(type).toEqual({ kind: 'array', items: { kind: 'unbounded', text: 'Matrix' } });
  });
});

describe('extraction cost', () => {
  const countPropertyReads = (declarations: readonly string[], returns: string): number => {
    const { checker, returnType } = inspectSubject({
      'subject.ts': [...declarations, `export declare function subject(): ${returns};`].join('\n'),
    });
    let propertyReads = 0;
    const counting: ts.TypeChecker = Object.assign(Object.create(checker), {
      getTypeOfSymbol: (symbol: ts.Symbol) => {
        propertyReads += 1;
        return checker.getTypeOfSymbol(symbol);
      },
    });
    createLinkedTypeExtractor(ts, counting).extractType(returnType);
    return propertyReads;
  };

  it('reads each property of a nested generic once, however many paths reach it', () => {
    const nest = (levels: number): string =>
      levels === 0 ? 'Leaf' : `Pair<${nest(levels - 1)}, ${nest(levels - 1)}>`;
    const reads = countPropertyReads(
      [
        'type Leaf = { readonly a: string; readonly b: string };',
        'type Pair<L, R> = { readonly left: L; readonly right: R };',
      ],
      nest(8),
    );
    // Eight levels of Pair with two properties each, plus the two properties of Leaf.
    expect(reads).toBe(18);
  });

  it('reads a diamond of shared types once per type', () => {
    const levels = Array.from({ length: 8 }, (_unused, index) => {
      const lower = index === 0 ? 'Leaf' : `Level${index}`;
      return `type Level${index + 1} = { readonly a: ${lower}; readonly b: ${lower}; readonly c: ${lower}; readonly d: ${lower} };`;
    });
    const reads = countPropertyReads(
      ['type Leaf = { readonly value: string };', ...levels],
      'Level8',
    );
    // Eight levels with four properties each, plus the one property of Leaf.
    expect(reads).toBe(33);
  });

  it('stops at the first branch of a generic that instantiates itself without end', () => {
    const reads = countPropertyReads(
      ['type Wide<T> = { readonly a: Wide<T[]>; readonly b: Wide<readonly T[]> };'],
      'Wide<string>',
    );
    // Sixty-four nested expansions of two properties each; the other branches are never entered.
    expect(reads).toBe(128);
  });
});

describe('union names', () => {
  const ANIMALS = [
    'type Cat = { readonly meow: string };',
    'type Dog = { readonly bark: string };',
    'type Animal = Cat | Dog;',
  ];

  it.each([
    ['the alias itself', 'Animal', 'Animal'],
    ['the alias made nullable inline', 'Animal | null', 'Animal'],
    ['an alias of the nullable alias', 'MaybeAnimal', 'Animal'],
    ['an alias that adds undefined to that alias', 'MaybeAnimal2', 'MaybeAnimal2'],
    ['an alias that lists members and null', 'MaybePet', 'MaybePet'],
  ])('names %s', (_label, returns, expected) => {
    const type = extract(
      [
        ...ANIMALS,
        'type MaybeAnimal = Animal | null;',
        'type MaybeAnimal2 = MaybeAnimal | undefined;',
        'type MaybePet = Cat | Dog | null;',
      ],
      returns,
    );
    const named = nameOf(type) ? type : withoutNullish(type)[0];
    expect(nameOf(named)?.name).toBe(expected);
    expect(withoutNullish(named).map((member) => nameOf(member)?.name)).toEqual(['Cat', 'Dog']);
  });

  it('does not name a nullable array after the alias of the array', () => {
    const type = extract(
      [...MODELS, 'type Users = readonly User[];', 'type Box<T> = { readonly value: T };'],
      '{ aliased: Box<Users | null>; inline: Box<readonly User[] | null> }',
    );
    const describeArgument = (property: string) =>
      nameOf(propertyOf(type, property))?.typeArguments.map((argument) =>
        argument.kind === 'union'
          ? argument.types.map((member) => member.kind).toSorted()
          : argument.kind,
      );
    expect(describeArgument('aliased')).toEqual([['array', 'primitive']]);
    expect(describeArgument('aliased')).toEqual(describeArgument('inline'));
  });

  it('does not name a nullable object after an alias of the nullable type', () => {
    const type = extract([...MODELS, 'type MaybeUser = User | null;'], 'MaybeUser');
    expect(nameOf(type)).toBeUndefined();
    expect(withoutNullish(type).map((member) => nameOf(member)?.name)).toEqual(['User']);
  });
});

describe('opaque types', () => {
  const TAGGED = [
    "type Cents = number & { __tag?: 'Cents' };",
    "type TextCents = string & { __tag?: 'Cents' };",
    "type Flag = boolean & { __tag?: 'Flag' };",
    "type Money = { readonly amount: number } & { __tag?: 'Money' };",
    'type Torn = string & { __tag?: 42 };',
    'type Page<T> = { readonly items: readonly T[] };',
  ];

  // Claims a type by the literal type of one property, the way a caller reads its own marker.
  // The tag is given to numbers and to strings, which the variant tells apart.
  const readTag = (checker: ts.TypeChecker) => (type: ts.Type) => {
    const tag = type.getProperty('__tag');
    const value = tag && checker.getNonNullableType(checker.getTypeOfSymbol(tag));
    if (value?.isStringLiteral()) {
      const variant = checker.isTypeAssignableTo(type, checker.getStringType()) ? 1 : 0;
      return { tag: value.value, variant };
    }
    return value?.isNumberLiteral() ? { problem: 'the tag is not a string' } : undefined;
  };

  const extractTagged = (returns: string): LinkedTypeInfo => {
    const { checker, returnType } = inspectSubject({
      'subject.ts': [...TAGGED, `export declare function subject(): ${returns};`].join('\n'),
    });
    return createLinkedTypeExtractor(ts, checker).reading(readTag(checker)).extractType(returnType);
  };

  const cents: LinkedTypeInfo = { kind: 'opaque', tag: 'Cents', variant: 0 };
  const nullType: LinkedTypeInfo = { kind: 'primitive', type: 'null' };
  const undefinedType: LinkedTypeInfo = { kind: 'primitive', type: 'undefined' };

  it.each<readonly [string, string, LinkedTypeInfo]>([
    ['a claimed primitive', 'Cents', cents],
    [
      'a claimed object, which is not expanded',
      'Money',
      { kind: 'opaque', tag: 'Money', variant: 0 },
    ],
    ['a claimed union', 'Flag', { kind: 'opaque', tag: 'Flag', variant: 0 }],
    [
      'the variant of a tag the reader gives to two types',
      'TextCents',
      { kind: 'opaque', tag: 'Cents', variant: 1 },
    ],
    [
      'a claimed type beside null and undefined',
      'Cents | null | undefined',
      { kind: 'union', types: [cents, undefinedType, nullType] },
    ],
    ['a claimed type in a list', 'readonly Cents[]', { kind: 'array', items: cents }],
    [
      'a type the reader claims and cannot read, with its problem',
      'Torn',
      { kind: 'opaque', problem: 'the tag is not a string' },
    ],
  ])('records %s', (_label, returns, expected) => {
    expect(extractTagged(returns)).toEqual(expected);
  });

  it('reads the members of a union one by one when the union as a whole is not claimed', () => {
    const type = extractTagged('Cents | Money');
    expect(type.kind === 'union' ? type.types.map((member) => member.kind) : []).toEqual([
      'opaque',
      'opaque',
    ]);
  });

  it('describes a claimed type argument by its tag', () => {
    const describeArguments = (returns: string) =>
      nameOf(extractTagged(returns))?.typeArguments.map((argument) =>
        argument.kind === 'union' ? argument.types.map((member) => member.kind) : argument.kind,
      );
    expect(describeArguments('Page<Cents>')).toEqual(['opaque']);
    expect(describeArguments('Page<Flag>')).toEqual(['opaque']);
    expect(describeArguments('Page<Cents | null>')).toEqual([['opaque', 'primitive']]);
  });

  it('reads a primitive, a literal and a type parameter as they are, alone and beside null', () => {
    const { checker, returnType } = inspectSubject({
      'subject.ts': [
        ...TAGGED,
        "export declare function subject<T>(): { a: number; b: number | null; c: 'on'; d: T; e: Page<number> };",
      ].join('\n'),
    });
    const asked: string[] = [];
    // Claims every type but the two objects the test reads into.
    const claimAll = (type: ts.Type) => {
      asked.push(checker.typeToString(type));
      return type.getProperty('a') || type.getProperty('items')
        ? undefined
        : { tag: 'Any', variant: 0 };
    };
    const type = createLinkedTypeExtractor(ts, checker).reading(claimAll).extractType(returnType);
    const kinds = (info: LinkedTypeInfo): unknown =>
      info.kind === 'union' ? info.types.map(kinds) : info.kind;
    expect(type.kind === 'object' ? type.properties.map((p) => kinds(p.type)) : []).toEqual([
      'primitive',
      ['primitive', 'primitive'],
      'literal',
      'typeParameter',
      'object',
    ]);
    // The type argument of `Page<number>` is read without asking as well.
    expect(asked).not.toContain('number');
  });

  it('gives instantiations over different claimed types different identities', () => {
    const [first, second] = identitiesOf(extractTagged('{ a: Page<Cents>; b: Page<Money> }'));
    expect(first).toBeDefined();
    expect(second).not.toBe(first);
  });
});

describe('properties', () => {
  it('marks accessors, which an instance does not own', () => {
    const type = extract(
      [
        'class Cat { constructor(readonly name: string) {} get meow(): string { return ""; } accessor age = 1; }',
      ],
      '{ direct: Cat; mapped: Readonly<Cat> }',
    );
    const accessors = (property: string) =>
      propertiesOf(propertyOf(type, property))
        .filter((candidate) => candidate.accessor)
        .map((candidate) => candidate.name);
    expect(accessors('direct')).toEqual(['meow', 'age']);
    expect(accessors('mapped')).toEqual(['meow', 'age']);
  });
});

describe('type parameters', () => {
  it('reports an unresolved type parameter instead of its constraint', () => {
    const type = extractReturn([
      ...MODELS,
      'export function subject<T extends User>(value: T): { direct: T; listed: readonly T[] } { return { direct: value, listed: [value] }; }',
    ]);
    expect(propertyOf(type, 'direct')).toEqual({ kind: 'typeParameter', name: 'T' });
    expect(propertyOf(type, 'listed')).toEqual({
      kind: 'array',
      items: { kind: 'typeParameter', name: 'T' },
    });
  });
});
