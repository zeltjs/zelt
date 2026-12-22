import type { ExtractRequestBodyIssue } from '@zeltjs/core';
import { Controller, createApp, http, Post, request } from '@zeltjs/core';
import * as v from 'valibot';
import { describe, expect, expectTypeOf, it } from 'vitest';

const SignupSchema = v.object({
  email: v.pipe(v.string(), v.email()),
  name: v.pipe(v.string(), v.minLength(3)),
  tags: v.array(v.string()),
});

type SignupIssue = ExtractRequestBodyIssue<ReturnType<typeof request<typeof SignupSchema>>>;

describe('validation issues from a Valibot schema', () => {
  it('sends field paths and Valibot rule details without echoing the request body', async () => {
    @Controller('/signup')
    class SignupController {
      @Post('/')
      async create(req = request(SignupSchema)) {
        return await req.body();
      }
    }

    const runtime = await createApp([http({ controllers: [SignupController] })]).createRuntime();
    const res = await runtime.http.fetch(
      new Request('http://localhost/signup/', {
        method: 'POST',
        body: JSON.stringify({ email: 'x', name: 'Al', tags: [1] }),
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      code: 'VALIDATION_FAILED',
      issues: [
        {
          message: 'Invalid email: Received "x"',
          path: ['email'],
          kind: 'validation',
          type: 'email',
          expected: null,
        },
        {
          message: 'Invalid length: Expected >=3 but received 2',
          path: ['name'],
          kind: 'validation',
          type: 'min_length',
          expected: '>=3',
          requirement: 3,
        },
        {
          message: 'Invalid type: Expected string but received 1',
          path: ['tags', 0],
          kind: 'schema',
          type: 'string',
          expected: 'string',
        },
      ],
    });
  });

  it('omits non-finite requirements instead of sending null', async () => {
    const schema = v.object({
      limit: v.pipe(v.number(), v.minValue(Infinity)),
      choice: v.picklist([1, Infinity]),
    });
    type Issue = ExtractRequestBodyIssue<ReturnType<typeof request<typeof schema>>>;
    expectTypeOf<Extract<Issue, { type: 'min_value' }>['requirement']>().toEqualTypeOf<
      number | undefined
    >();

    @Controller('/limits')
    class LimitsController {
      @Post('/')
      async create(req = request(schema)) {
        return await req.body();
      }
    }

    const runtime = await createApp([http({ controllers: [LimitsController] })]).createRuntime();
    const res = await runtime.http.fetch(
      new Request('http://localhost/limits/', {
        method: 'POST',
        body: JSON.stringify({ limit: 0, choice: 0 }),
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ issues: [{ type: 'min_value' }, { type: 'picklist' }] });
    expect(body).not.toHaveProperty('issues.0.requirement');
    expect(body).not.toHaveProperty('issues.1.requirement');
  });

  it('allows omitted requirements for overflowing literals and mixed bounds', () => {
    const _limits = (low: 1e999, high: -1e999) =>
      request(v.pipe(v.number(), v.minValue(low), v.maxValue(high)));
    type Issue = ExtractRequestBodyIssue<ReturnType<typeof _limits>>;
    expectTypeOf<undefined>().toExtend<Extract<Issue, { type: 'min_value' }>['requirement']>();
    expectTypeOf<undefined>().toExtend<Extract<Issue, { type: 'max_value' }>['requirement']>();

    const _bounded = (bound: number | bigint) =>
      request(v.pipe(v.union([v.number(), v.bigint()]), v.minValue(bound)));
    type MixedIssue = ExtractRequestBodyIssue<ReturnType<typeof _bounded>>;
    expectTypeOf<Extract<MixedIssue, { type: 'min_value' }>['requirement']>().toEqualTypeOf<
      number | undefined
    >();
  });

  it('types each issue by the rules the schema can report', () => {
    expectTypeOf<SignupIssue['path']>().toEqualTypeOf<readonly (string | number)[]>();
    expectTypeOf<Extract<SignupIssue, { type: 'min_length' }>['requirement']>().toEqualTypeOf<3>();
    expectTypeOf<Extract<SignupIssue, { type: 'email' }>['kind']>().toEqualTypeOf<'validation'>();
    expectTypeOf<SignupIssue['type']>().toEqualTypeOf<
      'object' | 'string' | 'email' | 'min_length' | 'array'
    >();
  });
});
