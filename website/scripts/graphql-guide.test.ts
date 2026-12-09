import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { App, ConfiguredFeature } from '@zeltjs/core';
import type { AnyGqlScalar, GraphqlResolverClass } from '@zeltjs/graphql';
import { computeGraphqlPrebuiltHash, isGqlScalar } from '@zeltjs/graphql';
import { generateGraphqlRuntimeForResolvers } from '@zeltjs/graphql/codegen';
import { valibotAdapter } from '@zeltjs/validator-valibot/openapi';
import { buildSchema, printSchema } from 'graphql';
import { afterAll, describe, expect, it } from 'vitest';
import { twoslashBlocks } from '../src/twoslash/code-blocks.lib';
import { importModule, virtualFiles, writeProject } from './guide-project.lib';
import { createReadCodeBlocks } from './markdown-code.lib';

// The guide is the user-facing contract. This test does not restate its code: it runs the
// guide's own code blocks and checks the schemas and responses the guide claims.
const websiteDir = join(import.meta.dirname, '..');
const workDir = join(websiteDir, '.generated/graphql-guide');
// Sample data differs by language; the expected names are the ones each guide prints.
const guides = {
  en: {
    path: join(websiteDir, 'docs/graphql.md'),
    names: { u1: 'Yamada Taro', first: 'Taro', last: 'Yamada', u2: 'John Doe' },
  },
  ja: {
    path: join(websiteDir, 'i18n/ja/docusaurus-plugin-content-docs/current/graphql.md'),
    names: { u1: '山田 太郎', first: '太郎', last: '山田', u2: 'John Doe' },
  },
};

function asResolver(value: unknown): GraphqlResolverClass;
function asResolver(value: unknown): unknown {
  if (typeof value !== 'function') throw new Error('Guide module does not export a resolver');
  return value;
}

function asApp(value: unknown): App<readonly ConfiguredFeature[]>;
function asApp(value: unknown): unknown {
  if (typeof value !== 'object' || value === null)
    throw new Error('Guide module does not export app');
  return value;
}

function asScalar(value: unknown): AnyGqlScalar;
function asScalar(value: unknown): unknown {
  if (!isGqlScalar(value)) throw new Error('Guide module does not export a gqlScalar');
  return value;
}

type Endpoint = {
  readonly schemaSdl: string;
  readonly query: (source: string) => Promise<unknown>;
};

const startGuideApp = async (
  dir: string,
  appFile: string,
  resolverExports: readonly (readonly [string, string])[],
  scalarExports: readonly (readonly [string, string])[] = [],
): Promise<Endpoint> => {
  const resolvers = await Promise.all(
    resolverExports.map(async ([file, name]) =>
      asResolver((await importModule(join(dir, file)))[name]),
    ),
  );
  const scalars = await Promise.all(
    scalarExports.map(async ([file, name]) =>
      asScalar((await importModule(join(dir, file)))[name]),
    ),
  );
  const runtime = await generateGraphqlRuntimeForResolvers(resolvers, {
    tsconfig: join(dir, 'tsconfig.json'),
    schemaAdapter: valibotAdapter,
    scalars,
  });
  const resolversHash = await computeGraphqlPrebuiltHash('/graphql', resolvers, scalars);
  const app = asApp((await importModule(join(dir, appFile)))['app']);
  const running = await app.createRuntime({
    prebuilt: { version: 1, features: { graphql: { graphql: { runtime, resolversHash } } } },
  });
  return {
    schemaSdl: runtime.schemaSdl,
    query: async (source) => {
      const response = await running.http.request('/graphql', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: source }),
      });
      return response.json();
    },
  };
};

const normalizedSchema = (sdl: string): string => printSchema(buildSchema(sdl));

const findBlock = (
  blocks: readonly string[],
  predicate: (code: string) => boolean,
  label: string,
): string => {
  const found = blocks.find(predicate);
  if (!found) throw new Error(`Missing guide code block: ${label}`);
  return found;
};

afterAll(async () => {
  await rm(workDir, { recursive: true, force: true });
});

const readCodeBlocks = createReadCodeBlocks();

describe.each(Object.entries(guides))('GraphQL guide (%s)', (lang, { path, names }) => {
  const loadGuide = async () => {
    const blocks = await readCodeBlocks(path, await readFile(path, 'utf8'));
    return {
      ts: twoslashBlocks(blocks).map(({ code }) => code),
      graphql: blocks.filter(({ lang }) => lang === 'graphql').map(({ value }) => value),
    };
  };
  let loaded: ReturnType<typeof loadGuide> | undefined;
  const load = () => (loaded ??= loadGuide());
  const project = async (block: string, name: string): Promise<string> => {
    const dir = join(workDir, `${lang}-${name}`);
    await writeProject(dir, virtualFiles(block));
    return dir;
  };

  it('runs the entry-point direct-value @Query example', async () => {
    const { ts } = await load();
    const block = findBlock(ts, (code) => code.includes('class StatusResolver'), 'StatusResolver');
    const dir = await project(block, 'entry');
    const endpoint = await startGuideApp(dir, 'app.ts', [['status.resolver.ts', 'StatusResolver']]);
    expect(await endpoint.query('{ health { status } }')).toEqual({
      data: { health: { status: true } },
    });
  }, 15_000);

  it('runs the Code-first Result, Pick, Page, and recursive Category example', async () => {
    const { ts, graphql } = await load();
    const block = findBlock(
      ts,
      (code) => code.includes('class AccountResolver'),
      'AccountResolver',
    );
    const dir = await project(
      `${block}\n${appFor('./account.resolver', ['AccountResolver'])}`,
      'result',
    );
    const endpoint = await startGuideApp(dir, 'app.ts', [
      ['account.resolver.ts', 'AccountResolver'],
    ]);
    expect(endpoint.schemaSdl).not.toContain('passwordHash');
    const excerpt = findBlock(
      graphql,
      (sdl) => sdl.includes('union ResultAccountNotFound'),
      'Result SDL',
    );
    for (const line of excerpt.split('\n').filter((l) => l.trim().startsWith('union '))) {
      expect(endpoint.schemaSdl).toContain(line.trim());
    }
    expect(
      await endpoint.query(`{
        accountPreview { id email }
        asyncAccount { ... on SuccessAccount { type value { id email } } }
        categories { name children { name } }
      }`),
    ).toEqual({
      data: {
        accountPreview: { id: 'acc-1', email: 'ada@example.com' },
        asyncAccount: { type: 'SUCCESS', value: { id: 'acc-1', email: 'ada@example.com' } },
        categories: { name: 'root', children: [] },
      },
    });
    expect(
      await endpoint.query(`mutation {
        updateAccount {
          ... on MutationUpdateAccountFailure {
            type
            error { ... on Forbidden { kind reason } }
          }
        }
      }`),
    ).toEqual({
      data: {
        updateAccount: {
          type: 'FAILURE',
          error: { kind: 'FORBIDDEN', reason: 'insufficient_role' },
        },
      },
    });
  }, 15_000);

  it('runs the custom scalar example across direct queries, Result unions, and Model fields', async () => {
    const { ts } = await load();
    const block = findBlock(
      ts,
      (code) => code.includes('class BillingResolver'),
      'BillingResolver',
    );
    const dir = await project(block, 'custom-scalars');
    const endpoint = await startGuideApp(
      dir,
      'app.ts',
      [['billing.resolver.ts', 'BillingResolver']],
      [['scalars.ts', 'MoneyScalar']],
    );
    expect(endpoint.schemaSdl).toContain('scalar Money');
    expect(endpoint.schemaSdl).toContain(
      'union ResultMoneyNotFound = FailureNotFound | SuccessMoney',
    );
    expect(endpoint.schemaSdl).toContain('price: Money!');
    expect(endpoint.schemaSdl).toContain('discountedPrice: Money!');
    expect(
      await endpoint.query(`{
        shippingFee
        quotePrice { ... on SuccessMoney { type value } }
        product { id price discountedPrice }
      }`),
    ).toEqual({
      data: {
        shippingFee: '$5.00',
        quotePrice: { type: 'SUCCESS', value: '$12.99' },
        product: { id: 'p1', price: '$20.00', discountedPrice: '$17.50' },
      },
    });
  }, 15_000);

  it('generates the schema shown for the minimal Query and ResolveField', async () => {
    const { ts, graphql } = await load();
    const block = findBlock(
      ts,
      (code) =>
        code.includes('class UserResolver') &&
        code.includes('return `User ${parent.id}`') &&
        !code.includes('createApp'),
      'Level 1 UserResolver',
    );
    const sdl = findBlock(
      graphql,
      (code) => code.includes('user(id: String!): User!'),
      'Level 1 SDL',
    );
    const dir = await project(`${block}\n${appFor('./user.resolver', ['UserResolver'])}`, 'level1');
    const endpoint = await startGuideApp(dir, 'app.ts', [['user.resolver.ts', 'UserResolver']]);
    expect(normalizedSchema(endpoint.schemaSdl)).toBe(normalizedSchema(sdl));
    expect(await endpoint.query('{ user(id: "u1") { id name } }')).toEqual({
      data: { user: { id: 'u1', name: 'User u1' } },
    });
  }, 15_000);

  it('supplies properties with a batch ResolveMultiField and computes name', async () => {
    const { ts } = await load();
    const block = findBlock(
      ts,
      (code) => code.includes("refs: readonly Pick<User, 'id'>[]") && !code.includes('@Relation()'),
      'Level 2 batch UserResolver',
    );
    const dir = await project(
      `${block}\n${appFor('./user.resolver', ['UserResolver'])}`,
      'level2-batch',
    );
    const endpoint = await startGuideApp(dir, 'app.ts', [['user.resolver.ts', 'UserResolver']]);
    expect(await endpoint.query('{ user(id: "u1") { name firstName lastName } }')).toEqual({
      data: { user: { name: names.u1, firstName: names.first, lastName: names.last } },
    });
    expect(await endpoint.query('{ users(ids: ["u2"]) { name } }')).toEqual({
      data: { users: [{ name: names.u2 }] },
    });
    expect(endpoint.schemaSdl).not.toContain('$familyNameFirst');
  });

  it('supplies properties with a single ResolveMultiField and computes name', async () => {
    const { ts } = await load();
    const block = findBlock(
      ts,
      (code) =>
        code.includes("user: Pick<User, 'id'>,") && code.includes('USERS_STORE.get(user.id)'),
      'Level 2 single UserResolver',
    );
    const dir = await project(
      `${block}\n${appFor('./user.resolver', ['UserResolver'])}`,
      'level2-single',
    );
    const endpoint = await startGuideApp(dir, 'app.ts', [['user.resolver.ts', 'UserResolver']]);
    expect(await endpoint.query('{ user(id: "u1") { name firstName lastName } }')).toEqual({
      data: { user: { name: names.u1, firstName: names.first, lastName: names.last } },
    });
    expect(await endpoint.query('{ users(ids: ["u2"]) { name } }')).toEqual({
      data: { users: [{ name: names.u2 }] },
    });
    expect(endpoint.schemaSdl).not.toContain('$familyNameFirst');
  });

  it('runs the nested Relation query of the completed app', async () => {
    const { ts, graphql } = await load();
    const block = findBlock(
      ts,
      (code) => code.includes('resolvers: [UserResolver, PostResolver]'),
      'Level 3 app',
    );
    const dir = await project(block, 'level3');
    const endpoint = await startGuideApp(dir, 'src/app.ts', [
      ['src/user.resolver.ts', 'UserResolver'],
      ['src/post.resolver.ts', 'PostResolver'],
    ]);
    const nested = findBlock(
      graphql,
      (code) => code.trimStart().startsWith('query {'),
      'nested query',
    );
    expect(await endpoint.query(nested)).toEqual({
      data: {
        users: [
          { name: names.u1, posts: [{ title: 'Hello', author: { name: names.u1 } }] },
          { name: names.u2, posts: [] },
        ],
      },
    });
  });

  it('composes Models with pagination, Result unions, and @Mutation in the same resolver', async () => {
    const { ts } = await load();
    const block = findBlock(
      ts,
      (code) => code.includes('class ComposedUserResolver'),
      'ComposedUserResolver',
    );
    const dir = await project(
      `${block}\n${appFor('./user.resolver', ['ComposedUserResolver'])}`,
      'composed',
    );
    const endpoint = await startGuideApp(dir, 'app.ts', [
      ['user.resolver.ts', 'ComposedUserResolver'],
    ]);
    expect(
      await endpoint.query(`{
        users { items { id name role } pageInfo { hasNextPage nextCursor } }
        findUser(id: "u1") { ... on SuccessUser { type value { id name role } } }
        missing: findUser(id: "u99") { ... on FailureNotFound { type error { kind userId } } }
      }`),
    ).toEqual({
      data: {
        users: {
          items: [
            { id: 'u1', name: 'Ada', role: 'ADMIN' },
            { id: 'u2', name: 'Grace', role: 'MEMBER' },
          ],
          pageInfo: { hasNextPage: false, nextCursor: null },
        },
        findUser: { type: 'SUCCESS', value: { id: 'u1', name: 'Ada', role: 'ADMIN' } },
        missing: { type: 'FAILURE', error: { kind: 'NOT_FOUND', userId: 'u99' } },
      },
    });
    expect(
      await endpoint.query(`mutation {
        promoteUser(id: "u2") { ... on SuccessUser { type value { id name role } } }
      }`),
    ).toEqual({
      data: {
        promoteUser: { type: 'SUCCESS', value: { id: 'u2', name: 'Grace', role: 'ADMIN' } },
      },
    });
  });
});

// Resolver-only blocks are mounted with this minimal app wrapper.
const appFor = (modulePath: string, resolvers: readonly string[]): string => `// @filename: app.ts
import { createApp, http } from '@zeltjs/core';
import { graphql } from '@zeltjs/graphql';
import { ${resolvers.join(', ')} } from '${modulePath}';

export const app = createApp([
  http({ children: [graphql({ path: '/graphql', resolvers: [${resolvers.join(', ')}] })] }),
]);
`;
