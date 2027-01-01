import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Controller, createApp, http, Post, request } from '@zeltjs/core';
import { GeneratorService } from '@zeltjs/hono-client';
import { generateOpenApi } from '@zeltjs/openapi';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';
import ts from 'typescript';
import { expect, it, onTestFinished } from 'vitest';
import {
  AppErrors,
  api,
  BinaryBodyMiddleware,
  BinOnly,
  Boundary,
  boundaries,
  Conflict,
  External,
  OpaqueBody,
  Order,
  root,
  Terminal,
  WireEdge,
} from '../src/contract.controller';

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
  expect(responses[401].content['application/json'].schema.anyOf).toHaveLength(2);
  for (const status of [400, 503])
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
  checkFiles(files);
}, 60000);

const checkFiles = (files: string[]) => {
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
};

it('follows each throwing scope, skipping siblings after rethrow', async () => {
  const runtime = await createApp([boundaries]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  expect((await runtime.http.request('/outer/boundary')).status).toBe(422);
  expect((await runtime.http.request('/outer/boundary', { headers: { fail: 'yes' } })).status).toBe(
    500,
  );
  for (const name of ['sync', 'async', 'handled'])
    expect((await runtime.http.request(`/${name}/boundary`)).status).toBe(500);
  const distDir = await output();
  const options = { distDir, tsconfig, schemaAdapter: valibotAdapter, schemaResolver: loadModule };
  await expect(generateOpenApi(boundaries, { ...options, strict: true })).rejects.toThrow(
    /outer.*DefaultErrorHandler/,
  );
  await generateOpenApi(boundaries, options);
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  expect(Object.keys(doc.paths['/outer/boundary'].post.responses)).toEqual([
    '200',
    '422',
    '500',
    'default',
  ]);
  for (const name of ['sync', 'async'])
    expect(Object.keys(doc.paths[`/${name}/boundary`].get.responses)).toEqual(['500', 'default']);
  expect(Object.keys(doc.paths['/handled/boundary'].get.responses)).toEqual([
    '400',
    '409',
    '415',
    '500',
  ]);
  const files = [];
  for (const portable of [false, true]) {
    const code = await new GeneratorService().generateFromApp(boundaries, {
      distDir,
      tsconfig,
      projectRoot,
      portable,
      loadModule,
    });
    const file = join(distDir, `scope-${portable}.ts`);
    files.push(file);
    await writeFile(
      file,
      code +
        `
      import type {UnknownResponses,ErrorResponses} from '@zeltjs/hono-client';
      type Assert<T extends true> = T;
      type Same<A,B> = [A,B] extends [B,A] ? true:false;
      type UnknownCheck = Assert<Same<UnknownResponses<AppType>['path'],'/outer/boundary'|'/sync/boundary'|'/async/boundary'>>;
      type Status<P> = Extract<ErrorResponses<AppType>,{path:P;method:'GET'}>['status'];
      type Outer = Assert<Same<Status<'/outer/boundary'>,422|500>>;
      type Post = Assert<Same<Extract<ErrorResponses<AppType>,{path:'/outer/boundary';method:'POST'}>['status'],422|500>>;
      type Sync = Assert<Same<Status<'/sync/boundary'>,500>>;
      type Async = Assert<Same<Status<'/async/boundary'>,500>>;
      type Handled = Assert<Same<Status<'/handled/boundary'>,400|409|415|500>>;
    `,
    );
  }
  checkFiles(files);
}, 60000);

it('imports middleware through its public package subpath in both clients', async () => {
  const distDir = await output();
  const pkg = join(distDir, 'node_modules', 'contract-probe');
  await mkdir(join(pkg, 'dist'), { recursive: true });
  await writeFile(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: 'contract-probe',
      type: 'module',
      exports: { './middleware': './dist/guard.ts' },
    }),
  );
  const entry = join(pkg, 'dist', 'guard.ts');
  await writeFile(
    entry,
    `import {Middleware,response} from '@zeltjs/core';
    @Middleware
    export default class { use(){return response().status(403).json({code:'DENIED'});} }`,
  );
  const { default: Guard } = await loadModule(entry);
  const app = http({ controllers: [Boundary], middlewares: [Guard] });
  // This package is visible from the generated file but absent from the application's TS program.
  await expect(
    generateOpenApi(app, {
      distDir,
      tsconfig,
      loadModule,
      schemaAdapter: valibotAdapter,
      schemaResolver: loadModule,
    }),
  ).rejects.toThrow(/GET .*boundary.*Cannot resolve HTTP contract.*use/);

  const files = [];
  for (const portable of [false, true]) {
    const code = await new GeneratorService().generateFromApp(app, {
      distDir,
      tsconfig,
      projectRoot,
      portable,
      loadModule,
    });
    if (!portable) expect(code).toContain("from 'contract-probe/middleware'");
    const file = join(distDir, `probe-${portable}.ts`);
    files.push(file);
    await writeFile(
      file,
      code +
        `
      import type {ErrorResponses} from '@zeltjs/hono-client';
      const forbidden:ErrorResponses<AppType>['status']=403;
    `,
    );
  }
  checkFiles(files);
}, 60000);

it('retains dictionary statuses, describes wire streams and excludes void handlers', async () => {
  const { counts } = await import('../src/contract.controller');
  const distDir = await output();
  await generateOpenApi(counts, { distDir, tsconfig, strict: true });
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  const body = (path: string, method: string, status: number, media: string) => {
    const ref = doc.paths[path][method].responses[status].content[media].schema.$ref;
    return doc.components.schemas[ref.split('/').pop()];
  };
  for (const [method, status] of [
    ['get', 200],
    ['post', 201],
  ] as const) {
    expect(body('/counts', method, status, 'application/json')).toMatchObject({
      type: 'object',
      additionalProperties: { type: 'number' },
    });
    expect(body('/counts', method, 202, 'text/plain')).toEqual({ type: 'string' });
  }
  expect(body('/counts/events', 'get', 200, 'text/event-stream')).toEqual({ type: 'string' });
  expect(body('/counts/bytes', 'get', 200, 'application/octet-stream')).toEqual({
    type: 'string',
    format: 'binary',
  });
  const code = await new GeneratorService().generateFromApp(counts, {
    distDir,
    tsconfig,
    loadModule,
  });
  const file = join(distDir, 'counts.ts');
  await writeFile(
    file,
    code +
      `
    import type {UnknownResponses} from '@zeltjs/hono-client';
    import type {hc} from 'hono/client';
    type Assert<T extends true>=T;
    type Known=Assert<[UnknownResponses<AppType>] extends [never]?true:false>;
    type Reply=Awaited<ReturnType<ReturnType<typeof hc<AppType>>['counts']['$post']>>;
    type Status=Assert<Reply['status'] extends 201|202|422?true:false>;
    const created:Reply['status']=201;
  `,
  );
  checkFiles([file]);
}, 60000);

it('uses ESM declarations and public subpath aliases in NodeNext', async () => {
  const distDir = await output();
  const dir = join(distDir, 'node_modules', 'contract-export');
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'contract-export',
      type: 'module',
      exports: {
        '.': './root.ts',
        './feature': { types: './public.ts', import: './runtime.ts' },
      },
    }),
  );
  await writeFile(join(dir, 'root.ts'), 'export class Guard {use(){return new Response()}}');
  await writeFile(
    join(dir, 'public.ts'),
    "import {response} from '@zeltjs/core'; export class PublicGuard {use(){return response().status(403).json({code:'DENIED'})}}",
  );
  const entry = join(dir, 'runtime.ts');
  await writeFile(
    entry,
    "import {Middleware,response} from '@zeltjs/core'; @Middleware class Guard {use(){return response().status(403).json({code:'DENIED'})}} export {Guard as PublicGuard};",
  );
  await writeFile(
    join(distDir, 'imports.ts'),
    "import 'contract-export'; import 'contract-export/feature'; import '@zeltjs/core';",
  );
  const config = join(distDir, 'tsconfig.json');
  await writeFile(
    config,
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2022',
        strict: true,
        skipLibCheck: true,
      },
      files: ['imports.ts', join(projectRoot, 'src/contract.controller.ts')],
    }),
  );
  const { PublicGuard } = await loadModule(entry);
  const app = http({ controllers: [Boundary], middlewares: [PublicGuard] });
  await generateOpenApi(app, {
    distDir,
    tsconfig: config,
    loadModule,
    schemaAdapter: valibotAdapter,
    schemaResolver: loadModule,
  });
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  expect(Object.keys(doc.paths['/boundary'].post.responses)).toEqual([
    '200',
    '400',
    '403',
    '415',
    '500',
    'default',
  ]);
  expect(doc.paths['/boundary'].post.responses.default.description).toBe(
    'Unknown response from errorHandler:DefaultErrorHandler',
  );
}, 60000);

it('preserves status and media type for an unknown body while still reporting it', async () => {
  const distDir = await output();
  const app = http({ controllers: [OpaqueBody], errorHandlers: [Terminal] });
  await generateOpenApi(app, { distDir, tsconfig });
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  const responses = doc.paths['/opaque-body'].post.responses;
  expect(Object.keys(responses)).toEqual(['201', '422']);
  const ref = responses['201'].content['application/json'].schema.$ref;
  expect(doc.components.schemas[ref.split('/').pop()]).toEqual({});
  expect(Object.keys(doc.paths['/opaque-body'].get.responses)).toEqual(['422', 'default']);
  await expect(generateOpenApi(app, { distDir, tsconfig, strict: true })).rejects.toThrow(
    /POST \/opaque-body.*controller/,
  );
  const files = [];
  for (const portable of [false, true]) {
    const code = await new GeneratorService().generateFromApp(app, {
      distDir,
      tsconfig,
      projectRoot,
      portable,
      loadModule,
    });
    const file = join(distDir, `opaque-${portable}.ts`);
    files.push(file);
    await writeFile(
      file,
      code +
        `
      import type {UnknownResponses} from '@zeltjs/hono-client';
      import type {hc} from 'hono/client';
      type Assert<T extends true> = T;
      type Same<A,B> = [A,B] extends [B,A] ? true:false;
      type Reply = Awaited<ReturnType<ReturnType<typeof hc<AppType>>['opaque-body']['$post']>>;
      type Status = Assert<Same<Reply['status'],201|422>>;
      type Body = Assert<Same<Awaited<ReturnType<Extract<Reply,{status:201}>['json']>>,unknown>>;
      type Source = Assert<Same<Extract<UnknownResponses<AppType>,{method:'POST'}>['source'],'controller'>>;
    `,
    );
  }
  checkFiles(files);
}, 60000);

it('describes binary body() as octet-stream binary, keeps {} open, and warns or stops on mixed opaque responses', async () => {
  const distDir = await output();
  const binaryOnly = http({
    controllers: [BinOnly],
    middlewares: [BinaryBodyMiddleware],
    errorHandlers: [Terminal],
  });
  const runtime = await createApp([binaryOnly]).createRuntime();
  onTestFinished(() => runtime.shutdown());
  const binaryRes = await runtime.http.request('/bin-only', { headers: { binary: 'yes' } });
  expect(binaryRes.status).toBe(202);
  expect(new Uint8Array(await binaryRes.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

  const strictWarnings: string[] = [];
  const binaryOpenApi = await generateOpenApi(binaryOnly, {
    distDir,
    tsconfig,
    strict: true,
    onWarn: (w) => strictWarnings.push(w),
  });
  expect(binaryOpenApi.warnings).toEqual([]);
  expect(strictWarnings).toEqual([]);
  const binaryDoc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  const binaryRef =
    binaryDoc.paths['/bin-only'].get.responses['202'].content['application/octet-stream'].schema
      .$ref;
  expect(binaryDoc.components.schemas[binaryRef.split('/').pop()]).toEqual({
    type: 'string',
    format: 'binary',
  });

  const wireApp = http({ controllers: [WireEdge], errorHandlers: [Terminal] });
  const openApiWarnings: string[] = [];
  const wireResult = await generateOpenApi(wireApp, {
    distDir,
    tsconfig,
    onWarn: (w) => openApiWarnings.push(w),
  });
  expect(wireResult.warnings).toEqual(openApiWarnings);
  expect(openApiWarnings.some((w) => w.includes('GET /wire-edge/empty-type'))).toBe(true);
  expect(openApiWarnings.some((w) => w.includes('GET /wire-edge/empty-json'))).toBe(true);
  expect(
    openApiWarnings.some(
      (w) => w.includes('GET /wire-edge/mixed') && w.includes('does not cover documented statuses'),
    ),
  ).toBe(true);

  const wireDoc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  expect(Object.keys(wireDoc.paths['/wire-edge/empty-type'].get.responses)).toEqual([
    '422',
    'default',
  ]);
  const emptyJsonRef =
    wireDoc.paths['/wire-edge/empty-json'].get.responses['200'].content['application/json'].schema
      .$ref;
  expect(wireDoc.components.schemas[emptyJsonRef.split('/').pop()]).toEqual({});
  expect(Object.keys(wireDoc.paths['/wire-edge/mixed'].get.responses)).toEqual([
    '200',
    '422',
    'default',
  ]);

  await expect(
    generateOpenApi(wireApp, { distDir, tsconfig, strict: true, onWarn: () => {} }),
  ).rejects.toThrow(/GET \/wire-edge\/empty-type.*controller/);

  const generator = new GeneratorService();
  for (const portable of [false, true]) {
    const clientWarnings: string[] = [];
    const code = await generator.generateFromApp(wireApp, {
      distDir,
      tsconfig,
      projectRoot,
      portable,
      loadModule,
      onWarn: (w) => clientWarnings.push(w),
    });
    expect(code).toContain('/wire-edge/mixed');
    expect(clientWarnings.some((w) => w.includes('GET /wire-edge/mixed'))).toBe(true);

    await expect(
      generator.generateFromApp(wireApp, {
        distDir,
        tsconfig,
        projectRoot,
        portable,
        loadModule,
        strict: true,
        onWarn: () => {},
      }),
    ).rejects.toThrow(/unknown_response.*GET \/wire-edge/);

    const closedWarnings: string[] = [];
    await generator.generateFromApp(
      root,
      {
        distDir,
        tsconfig,
        projectRoot,
        portable,
        loadModule,
        strict: true,
        onWarn: (w) => closedWarnings.push(w),
      },
      api,
    );
    expect(closedWarnings).toEqual([]);
  }

  // Omitting tsconfig still inspects using the default tsconfig.json when onWarn is provided
  const defaultTsconfigWarnings: string[] = [];
  await generator.generateFromApp(wireApp, {
    distDir,
    loadModule,
    onWarn: (w) => defaultTsconfigWarnings.push(w),
  });
  expect(defaultTsconfigWarnings.some((w) => w.includes('GET /wire-edge/mixed'))).toBe(true);
}, 60000);

it('resolves transitive dependency middleware through owner types for OpenAPI and direct re-export for Hono Client', async () => {
  const distDir = await output();
  const outerDir = join(distDir, 'node_modules', 'outer-reexport');
  const innerDir = join(outerDir, 'node_modules', 'inner-hidden');
  await mkdir(innerDir, { recursive: true });
  await writeFile(
    join(distDir, 'package.json'),
    JSON.stringify({
      name: 'transitive-app',
      type: 'module',
      dependencies: { 'outer-reexport': '1.0.0' },
    }),
  );
  await writeFile(
    join(innerDir, 'package.json'),
    JSON.stringify({
      name: 'inner-hidden',
      type: 'module',
      exports: { '.': './index.ts' },
    }),
  );
  await writeFile(
    join(innerDir, 'index.ts'),
    `import { Middleware, response } from '@zeltjs/core';
    @Middleware
    export class TransitiveGuard {
      use() { return response().status(403).json({ code: 'TRANSITIVE_DENIED' as const }); }
    }
    @Middleware
    export class UnreexportedGuard {
      use() { return response().status(418).json({ code: 'HIDDEN_INNER' as const }); }
    }`,
  );
  await writeFile(
    join(outerDir, 'package.json'),
    JSON.stringify({
      name: 'outer-reexport',
      type: 'module',
      dependencies: { 'inner-hidden': '1.0.0' },
      exports: { '.': './index.ts' },
    }),
  );
  await writeFile(join(outerDir, 'index.ts'), `export { TransitiveGuard } from 'inner-hidden';`);
  await writeFile(join(distDir, 'entry.ts'), `import 'outer-reexport'; import '@zeltjs/core';`);
  const config = join(distDir, 'tsconfig.json');
  await writeFile(
    config,
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2022',
        strict: true,
        skipLibCheck: true,
      },
      files: ['entry.ts', join(projectRoot, 'src/contract.controller.ts')],
    }),
  );

  const { TransitiveGuard } = await loadModule(join(outerDir, 'index.ts'));
  const { UnreexportedGuard } = await loadModule(join(innerDir, 'index.ts'));

  // OpenAPI resolves TransitiveGuard.use() even though inner-hidden is not directly resolvable from distDir
  const reexportedApp = http({
    controllers: [BinOnly],
    middlewares: [TransitiveGuard],
    errorHandlers: [Terminal],
  });
  await generateOpenApi(reexportedApp, {
    distDir,
    tsconfig: config,
    loadModule,
    strict: true,
  });
  const doc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  expect(Object.keys(doc.paths['/bin-only'].get.responses)).toEqual(['200', '403', '422']);

  // Standard Hono Client emits import from direct dependency 'outer-reexport', not 'inner-hidden'
  const generator = new GeneratorService();
  const code = await generator.generateFromApp(reexportedApp, {
    distDir,
    tsconfig: config,
    loadModule,
    strict: true,
  });
  expect(code).toContain("from 'outer-reexport'");
  expect(code).not.toContain('inner-hidden');
  const clientFile = join(distDir, 'transitive-client.ts');
  await writeFile(
    clientFile,
    code +
      `\nimport type { ErrorResponses } from '@zeltjs/hono-client';\nconst s: ErrorResponses<AppType>['status'] = 403;\n`,
  );
  checkFiles([clientFile]);

  // When a transitive middleware is not re-exported by any direct dependency, Hono Client fails cleanly
  const unreexportedApp = http({
    controllers: [BinOnly],
    middlewares: [UnreexportedGuard],
    errorHandlers: [Terminal],
  });
  await expect(
    generator.generateFromApp(unreexportedApp, {
      distDir,
      tsconfig: config,
      loadModule,
    }),
  ).rejects.toThrow(/EXPORT_NOT_FOUND.*inner-hidden/);

  // Multiple versions of the same package name: app has dup-inner@1 (401), outer re-exports dup-inner@2 (403)
  const dupV1Dir = join(distDir, 'node_modules', 'dup-inner');
  const dupOuterDir = join(distDir, 'node_modules', 'dup-outer');
  const dupV2Dir = join(dupOuterDir, 'node_modules', 'dup-inner');
  await mkdir(dupV1Dir, { recursive: true });
  await mkdir(dupV2Dir, { recursive: true });
  await writeFile(
    join(distDir, 'package.json'),
    JSON.stringify({
      name: 'transitive-app',
      type: 'module',
      dependencies: {
        'outer-reexport': '1.0.0',
        'dup-inner': '1.0.0',
        'dup-outer': '1.0.0',
      },
    }),
  );
  await writeFile(
    join(dupV1Dir, 'package.json'),
    JSON.stringify({
      name: 'dup-inner',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.ts' },
    }),
  );
  await writeFile(
    join(dupV1Dir, 'index.ts'),
    `import { Middleware, response } from '@zeltjs/core';
    @Middleware
    export class Guard {
      use() { return response().status(401).json({ code: 'V1_UNAUTHORIZED' as const }); }
    }`,
  );
  await writeFile(
    join(dupV2Dir, 'package.json'),
    JSON.stringify({
      name: 'dup-inner',
      version: '2.0.0',
      type: 'module',
      exports: { '.': './index.ts' },
    }),
  );
  await writeFile(
    join(dupV2Dir, 'index.ts'),
    `import { Middleware, response } from '@zeltjs/core';
    @Middleware
    export class Guard {
      use() { return response().status(403).json({ code: 'V2_FORBIDDEN' as const }); }
    }`,
  );
  await writeFile(
    join(dupOuterDir, 'package.json'),
    JSON.stringify({
      name: 'dup-outer',
      type: 'module',
      dependencies: { 'dup-inner': '2.0.0' },
      exports: { '.': './index.ts' },
    }),
  );
  await writeFile(join(dupOuterDir, 'index.ts'), `export { Guard } from 'dup-inner';`);
  await writeFile(
    join(distDir, 'entry.ts'),
    `import 'outer-reexport'; import 'dup-inner'; import 'dup-outer'; import '@zeltjs/core';`,
  );
  const dupConfig = join(distDir, 'tsconfig.dup.json');
  await writeFile(
    dupConfig,
    JSON.stringify({
      compilerOptions: {
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        target: 'ES2022',
        strict: true,
        skipLibCheck: true,
      },
      files: ['entry.ts', join(projectRoot, 'src/contract.controller.ts')],
    }),
  );
  const { Guard: V2Guard } = await loadModule(join(dupOuterDir, 'index.ts'));
  const dupApp = http({
    controllers: [BinOnly],
    middlewares: [V2Guard],
    errorHandlers: [Terminal],
  });
  await generateOpenApi(dupApp, {
    distDir,
    tsconfig: dupConfig,
    loadModule,
    strict: true,
  });
  const dupDoc = JSON.parse(await readFile(join(distDir, 'openapi.json'), 'utf8'));
  expect(Object.keys(dupDoc.paths['/bin-only'].get.responses)).toEqual(['200', '403', '422']);

  const dupCode = await generator.generateFromApp(dupApp, {
    distDir,
    tsconfig: dupConfig,
    loadModule,
    strict: true,
  });
  expect(dupCode).toContain("from 'dup-outer'");
  expect(dupCode).not.toContain("from 'dup-inner'");
  const dupClientFile = join(distDir, 'dup-client.ts');
  await writeFile(
    dupClientFile,
    dupCode +
      `\nimport type { ErrorResponses } from '@zeltjs/hono-client';\ntype Assert<T extends true> = T;\ntype Has403 = Assert<403 extends ErrorResponses<AppType>['status'] ? true : false>;\ntype No401 = Assert<401 extends ErrorResponses<AppType>['status'] ? false : true>;\n`,
  );
  checkFiles([dupClientFile]);
}, 60000);
