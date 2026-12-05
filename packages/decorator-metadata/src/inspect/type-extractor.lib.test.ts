import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { inspectSubject } from '../test/fixtures/in-memory-program';
import { createTypeExtractor, getPromisedType } from './type-extractor.lib';

describe('Promise detection', () => {
  it('unwraps the built-in Promise when a source file augments it', () => {
    const { checker, returnType } = inspectSubject({
      'augmentation.ts': [
        'export {};',
        'declare global {',
        '  interface Promise<T> {',
        '    zzTap(fn: (value: T) => void): Promise<T>;',
        '  }',
        '}',
      ].join('\n'),
      'subject.ts': [
        'type User = { readonly id: string };',
        'export declare function subject(): Promise<User>;',
      ].join('\n'),
    });
    const { extractType } = createTypeExtractor(ts, checker, 'always');

    const promised = getPromisedType(returnType);

    expect(promised && checker.typeToString(promised)).toBe('User');
    expect(extractType(returnType).kind).toBe('promise');
  });

  it('does not unwrap a Promise class declared in a source file', () => {
    const { returnType } = inspectSubject({
      'subject.ts': [
        'class Promise<T> {',
        '  constructor(readonly value: T) {}',
        '}',
        'export declare function subject(): Promise<string>;',
      ].join('\n'),
    });

    expect(getPromisedType(returnType)).toBeUndefined();
  });

  it('unwraps an alias of Promise', () => {
    const { checker, returnType } = inspectSubject({
      'subject.ts': [
        'type Later<T> = Promise<T>;',
        'export declare function subject(): Later<string>;',
      ].join('\n'),
    });
    const { extractType } = createTypeExtractor(ts, checker, 'always');

    expect(extractType(returnType)).toEqual({
      kind: 'promise',
      inner: { kind: 'primitive', type: 'string' },
    });
  });
});
