import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Controller, createApp, http, Post, request } from '@zeltjs/core';
import { GeneratorService } from '@zeltjs/hono-client';
import { generateOpenApi } from '@zeltjs/openapi';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';
import ts from 'typescript';
import { expect, it, onTestFinished } from 'vitest';
import { AppErrors, api, Conflict, External, Order, root } from '../src/contract.controller';

const projectRoot = resolve(__dirname, '..');
const tsconfig = join(projectRoot, 'tsconfig.json');
const loadModule = async (file: string) => import(file);
const output = async () => {
  const dir = join(projectRoot, '.tmp');
  await mkdir(dir, { recursive: true });
  const distDir = await mkdtemp(join(dir, 'contracts-'));
  onTestFinished(() => rm(distDir, { recursive: true, force: true }));
  return distDir;
};

it('preserves opaque responses and gives the terminal handler all request failures', async () => {
  @Controller('/input')
  class Input {
    @Post('/') async read(req = request(Order)) {
      const { id } = await req.body();
      throw new Error(id);
    }
  }
  const runtime = await createApp([
    http({
      controllers: [External],
      children: [http({ controllers: [Input], errorHandlers: [Conflict, AppErrors] })],
    }),
  ]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  for (const [path, status, body] of [
    ['raw', 202, 'from proxy'],
    ['dynamic', 203, 'dynamic'],
    ['throw', 410, 'gone'],
  ] as const) {
    const result = await runtime.http.request(`/external/${path}`);
    expect(result.status).toBe(status);
    expect(await result.text()).toBe(body);
  }
  for (const [body, status, code] of [
    ['{}', 400, 'INVALID_INPUT'],
    ['{', 400, 'BAD_BODY'],
    ['text', 415, 'BAD_MEDIA'],
    ['{"id":"conflict"}', 409, 'CONFLICT'],
    ['{"id":"private"}', 500, 'FAILURE'],
  ] as const) {
    const res = await runtime.http.request('/input', {
      method: 'POST',
      body,
      headers: { 'content-type': status === 415 ? 'text/plain' : 'application/json' },
    });
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code });
  }
});

it('checks strict and permissive contracts in OpenAPI, standard and portable clients', async () => {
  const distDir = await output();
  const options = { distDir, tsconfig, schemaAdapter: valibotAdapter, schemaResolver: loadModule };
  await generateOpenApi(root, { ...options, module: api, strict: true });
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  const responses = doc.paths['/api/orders'].post.responses;
  const statuses = [201, 400, 401, 403, 409, 415, 429, 500, 503];
  expect(Object.keys(responses).map(Number)).toEqual(statuses);
  for (const status of [400, 401, 503])
    expect(responses[status].content['application/json'].schema.oneOf).toHaveLength(2);
  expect(JSON.stringify(doc)).not.toMatch(
    /INTERNAL_ERROR|VALIDATION_FAILED|BAD_REQUEST|UNSUPPORTED_MEDIA_TYPE/,
  );
  await expect(generateOpenApi(root, { ...options, strict: true })).rejects.toThrow(
    /GET \/external\/raw.*controller/,
  );
  await generateOpenApi(root, options);
  const all = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  for (const path of ['raw', 'dynamic'])
    expect(Object.keys(all.paths[`/external/${path}`].get.responses)).toEqual(['500', 'default']);
  const generator = new GeneratorService();
  const files: string[] = [];
  for (const portable of [false, true]) {
    for (const module of [api, undefined]) {
      const code = await generator.generateFromApp(
        root,
        { distDir, tsconfig, projectRoot, portable, loadModule },
        module,
      );
      const file = join(distDir, `client-${portable}-${module ? 'api' : 'all'}.ts`);
      files.push(file);
      const check = module ? 'never' : "'/external/raw' | '/external/dynamic' | '/external/throw'";
      const source = module ? 'never' : "'controller' | 'errorHandler:DefaultErrorHandler'";
      await writeFile(
        file,
        code +
          `
        import type { UnknownResponses, ErrorResponses } from '@zeltjs/hono-client';
        import type {hc} from 'hono/client';
        type Assert<T extends true> = T;
        type Same<A,B> = [A,B] extends [B,A] ? true:false;
        type UnknownCheck = Assert<Same<UnknownResponses<AppType>['path'],${check}>>;
        type SourceCheck=Assert<Same<UnknownResponses<AppType>['source'],${source}>>;
        type Client=ReturnType<typeof hc<AppType>>;
        type Reply=Awaited<ReturnType<Client['api']['orders']['$post']>>;
        type StatusCheck=Assert<Same<Reply['status'],${statuses.join('|')}>>;
        type Errors=Extract<ErrorResponses<AppType>,{path:'/api/orders'}>;
        type Codes=Errors['body']['code'];
        type FormatCheck=Assert<Same<Codes,'INVALID_INPUT'|'BAD_BODY'|'BAD_MEDIA'|'FAILURE'|'CONFLICT'|'OFFLINE'|'UNAUTHORIZED'|'FORBIDDEN'|'RATE_LIMIT_EXCEEDED'|'RATE_LIMIT_UNAVAILABLE'>>;
      `,
      );
    }
  }
  const program = ts.createProgram(files, {
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  });
  expect(
    ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')),
  ).toEqual([]);
}, 60000);
