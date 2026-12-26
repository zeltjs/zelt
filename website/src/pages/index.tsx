import Link from '@docusaurus/Link';
import Translate, { translate } from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import MDXContent from '@theme/MDXContent';
import { useState } from 'react';
import Command from './_command.mdx';
import GraphCode from './_graphql.mdx';
import Greeter from './_greeter.mdx';
import Controller from './_hero-code.mdx';
import styles from './index.module.css';

const adapters = [
  {
    name: 'Node.js',
    fn: 'onNode',
    to: '/docs/getting-started/node',
    setup: (
      <Translate id="home.onNode">
        Call httpServer.listen() on the Node.js runtime to accept requests on a port.
      </Translate>
    ),
  },
  {
    name: <Translate id="home.test">In-process tests</Translate>,
    fn: 'onTest',
    to: '/docs/testing/e2e',
    setup: (
      <Translate id="home.onTest">
        Switch to a test database and call the handler without opening a port.
      </Translate>
    ),
  },
  {
    name: 'Cloudflare Workers',
    fn: 'onCloudflareWorkers',
    to: '/docs/getting-started/cloudflare-workers',
    setup: (
      <Translate id="home.onCloudflareWorkers">
        Export the app’s fetch handler for Workers to invoke.
      </Translate>
    ),
  },
  {
    name: 'AWS Lambda',
    fn: 'onLambda',
    to: '/docs/getting-started/lambda',
    setup: <Translate id="home.onLambda">Pass API Gateway events to the HTTP handler.</Translate>,
  },
  {
    name: 'Electron',
    fn: 'onElectron',
    to: '/docs/getting-started/electron',
    setup: (
      <Translate id="home.onElectron">
        Route renderer requests to the main process over IPC.
      </Translate>
    ),
  },
  {
    name: 'tinyjs',
    fn: 'onTinyjs',
    to: '/docs/getting-started/tinyjs',
    setup: (
      <Translate id="home.onTinyjs">
        Connect a native WebView to the controller without a local HTTP server.
      </Translate>
    ),
  },
  {
    name: 'Bun',
    fn: 'onBun',
    to: '/docs/getting-started/bun',
    setup: <Translate id="home.onBun">Serve requests with Bun’s built-in HTTP server.</Translate>,
  },
  {
    name: 'txiki.js',
    fn: 'onTxiki',
    to: '/docs/getting-started/txiki',
    setup: (
      <Translate id="home.onTxiki">
        Use sync context mode to run the backend without Node.js.
      </Translate>
    ),
  },
] as const;

function TentDrawing() {
  return (
    <figure className={styles.drawing}>
      <svg viewBox="0 0 700 287" aria-hidden="true" strokeLinecap="round">
        <defs>
          <pattern id="grid" width="18" height="18" patternUnits="userSpaceOnUse">
            <path d="M18 0H0V18" stroke="currentColor" opacity=".22" fill="none" />
          </pattern>
          <pattern
            id="hatch"
            width="9"
            height="9"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <path d="M0 0V9" stroke="#ee5649" strokeWidth="2" />
          </pattern>
          <g id="tent">
            <path
              d="M-13 -24L0 0L13 -24M-90 164L-101 151M90 164L101 151"
              stroke="currentColor"
              strokeWidth="6"
              fill="none"
            />
            <path d="M-90 164L-6 4Q0 -6 6 4L90 164H42L3 82Q0 76 -3 82L-42 164Z" />
            <path d="M-36 164L0 88L36 164Z" fill="currentColor" stroke="none" />
          </g>
        </defs>
        <rect x="64" y="49" width="234" height="222" fill="url(#grid)" />
        <g stroke="currentColor" opacity=".7" fill="none" strokeWidth=".9">
          <path d="M11 253H690M170 89H54V253M89 253V275M269 253V275M89 269H269M50 96L54 89L58 96M50 246L54 253L58 246M96 265L89 269L96 273M262 265L269 269L262 273" />
          <path d="M188 88L506 41" strokeDasharray="3 3" />
        </g>
        <use href="#tent" transform="translate(179 89)" fill="url(#hatch)" stroke="currentColor" />
        <use href="#tent" transform="translate(515 40) scale(1.3)" fill="#ee5649" />
      </svg>
      <figcaption>
        <span>
          <Translate id="home.plan">Blueprint</Translate>
        </span>
        <span>
          <Translate id="home.runtime">Runtime</Translate>
        </span>
      </figcaption>
    </figure>
  );
}

function Structure({ route }: { route: string }) {
  return (
    <section>
      <div className={styles.label}>
        01 / <Translate id="home.structure">Structure</Translate>
      </div>
      <h2>
        <Translate id="home.familiar">Familiar TypeScript.</Translate>
      </h2>
      <p>
        <Translate id="home.structureText">
          The controller handles HTTP. The service decides what to say. Declare the dependency with
          inject() and ZeltJS supplies the service.
        </Translate>
      </p>
      <div className={styles.source}>
        <div className={styles.file}>hello.controller.ts</div>
        <MDXContent>
          <div className={styles.controller}>
            <code>
              @Controller('<mark>/{route}</mark>')
            </code>
            <Controller />
          </div>
          <details>
            <summary>
              <Translate id="home.service">Greeter service</Translate>
            </summary>
            <Greeter />
          </details>
          <details>
            <summary>
              <Translate id="home.cli">Use Greeter in a standalone CLI</Translate>
            </summary>
            <Command />
            <Link to="/docs/command">
              <Translate id="home.commands">Build a CLI</Translate> →
            </Link>
          </details>
        </MDXContent>
      </div>
    </section>
  );
}

function Blueprint({ route, onRename }: { route: string; onRename: () => void }) {
  const prefix = <mark>/{route}</mark>;
  return (
    <section>
      <div className={styles.label}>02 / Blueprint</div>
      <h2>
        <Translate id="home.before">Your application, before it runs.</Translate>
      </h2>
      <p>
        <Translate id="home.beforeText">
          ZeltJS reads the features, types, and dependencies declared in your code to build a
          blueprint of your application. Before the app starts, you can use that blueprint to
          generate API specs and see how the parts fit together.
        </Translate>
      </p>
      <div className={styles.blueprint}>
        <div>
          <h3>Blueprint</h3>
          <small>
            <Translate id="home.meta">HTTP route metadata</Translate>
          </small>
          <button type="button" onClick={onRename}>
            {route === 'hello' ? (
              <Translate id="home.rename">Rename route</Translate>
            ) : (
              <Translate id="home.restore">Restore route</Translate>
            )}
          </button>
        </div>
        <code aria-live="polite">
          method: 'GET'
          <br />
          fullPath: '{prefix}/:name'
          <br />
          methodName: 'greet'
        </code>
      </div>
      <div className={styles.uses}>
        <div>
          <h3>
            <Translate id="home.live">Live request</Translate>
          </h3>
          <p>
            <Translate id="home.liveText">Call the route on a running app.</Translate>
          </p>
          <code>
            GET {prefix}/Ada
            <br />
            {'{ "message": "Hi, Ada!" }'}
          </code>
        </div>
        <div>
          <h3>
            <Link to="/docs/openapi">
              <Translate id="home.spec">OpenAPI spec</Translate> ↗
            </Link>
          </h3>
          <p>
            <Translate id="home.specText">Publish the path and its parameters.</Translate>
          </p>
          <code>
            paths:
            <br />
            {'  '}
            {prefix}/{'{name}:'}
            <br />
            {'    get: …'}
          </code>
        </div>
        <div>
          <h3>
            <Link to="/docs/hono-client">
              <Translate id="home.client">Typed client</Translate> ↗
            </Link>
          </h3>
          <p>
            <Translate id="home.clientText">Catch outdated calls in TypeScript.</Translate>
          </p>
          <code>
            client.<mark>{route}</mark>[':name'].$get({'{'}
            <br />
            {"  param: { name: 'Ada' }"}
            <br />
            {'})'}
          </code>
        </div>
        <div>
          <h3>Zelt Studio</h3>
          <p>
            <Translate id="home.studio">
              Even in an unfamiliar app, use the architecture map to find the code you need to
              change.
            </Translate>
          </p>
          <code>
            GET {prefix}/:name
            <br />
            {'  ↳ HelloController.greet'}
            <br />
            {'    ↳ Greeter'}
          </code>
        </div>
      </div>
    </section>
  );
}

function RuntimeMap() {
  return (
    <figure className={styles.runtimeMap}>
      <svg
        className={styles.connections}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <g id="runtime-connection" fill="none" stroke="currentColor">
            <path d="M29 25H32L38 44H41" vectorEffect="non-scaling-stroke" />
            <path
              d="M30.4 23.6L29 25l1.4 1.4M39.6 42.6L41 44l-1.4 1.4"
              vectorEffect="non-scaling-stroke"
              strokeWidth="1.5"
            />
          </g>
        </defs>
        <use href="#runtime-connection" />
        <use href="#runtime-connection" transform="translate(100 0) scale(-1 1)" />
        <use href="#runtime-connection" transform="translate(0 100) scale(1 -1)" />
        <use href="#runtime-connection" transform="translate(100 100) scale(-1 -1)" />
      </svg>
      <div className={styles.app}>
        <svg viewBox="-110 -34 220 207" aria-hidden="true">
          <use href="#tent" fill="#ee5649" strokeLinecap="round" />
        </svg>
        app
      </div>
      <div>
        <svg viewBox="0 0 80 60" aria-hidden="true">
          <rect x="10" y="7" width="60" height="19" rx="3" />
          <rect x="10" y="34" width="60" height="19" rx="3" />
          <path d="M18 16h12M18 44h12M16 26v8m48-8v8" />
          <path stroke="#ee5649" strokeWidth="4" d="M59 16h1M59 44h1" />
        </svg>
        <strong>
          <Translate id="home.server">Server</Translate>
        </strong>
        <small>
          Node.js · Bun<span>txiki.js</span>
        </small>
      </div>
      <div>
        <svg viewBox="0 0 80 60" aria-hidden="true">
          <path d="M23 48a14 14 0 1 1 1-28a20 20 0 0 1 38 5a12 12 0 0 1-1 23Z" />
          <path stroke="#ee5649" d="M35 25l-7 7 7 7m10-14 7 7-7 7" />
        </svg>
        <strong>
          <Translate id="home.serverless">Serverless</Translate>
        </strong>
        <small>
          Workers<span>Lambda</span>
        </small>
      </div>
      <div>
        <svg viewBox="0 0 80 60" aria-hidden="true">
          <rect x="9" y="6" width="62" height="39" rx="3" />
          <path d="M34 45l-2 9m14-9 2 9m-23 0h30M9 36h62" />
          <path stroke="#ee5649" d="M31 28l9-15 9 15Z" />
        </svg>
        <strong>
          <Translate id="home.desktop">Desktop</Translate>
        </strong>
        <small>
          Electron<span>tinyjs</span>
        </small>
      </div>
      <div>
        <svg viewBox="0 0 80 60" aria-hidden="true">
          <rect x="10" y="7" width="60" height="46" rx="3" />
          <path d="M10 18h60M17 12.5h1m4 0h1m4 0h1M21 28l7 6-7 6m11 1h8" />
          <path stroke="#ee5649" strokeWidth="3" d="M46 34l5 5 10-11" />
        </svg>
        <strong>
          <Translate id="home.tests">Tests</Translate>
        </strong>
        <small>onTest</small>
      </div>
    </figure>
  );
}

function Runtime({ route }: { route: string }) {
  return (
    <section>
      <div className={styles.label}>
        03 / <Translate id="home.runtimeLabel">Runtime</Translate>
      </div>
      <h2>
        <Translate id="home.anywhere">One blueprint. Run anywhere.</Translate>
      </h2>
      <p>
        <Translate id="home.runtimeText">
          Switch adapters to run the same request handler and service in each environment.
        </Translate>
      </p>
      <RuntimeMap />
      <div className={styles.appFlow}>
        <strong>
          <Translate id="home.appFlow">Defined by your app</Translate>
        </strong>
        <code>
          GET /{route}/:name <span>→</span> HelloController.greet <span>→</span> Greeter.greet
        </code>
      </div>
      <h3 className={styles.setup}>
        <Translate id="home.setup">Connecting the app to each runtime</Translate>
      </h3>
      <div className={styles.adapters}>
        {adapters.map(({ name, fn, to, setup }) => (
          <Link key={fn} to={to}>
            <strong>{name}</strong>
            <code>
              {fn}
              <span>(app)</span>
            </code>
            <span>{setup}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

function GraphQLSection() {
  const [viaPost, setViaPost] = useState(true);

  return (
    <section>
      <div className={styles.label}>04 / GraphQL</div>
      <h2>
        <Translate id="home.graphTitle">Model-based GraphQL.</Translate>
      </h2>
      <p>
        <Translate id="home.graphText">
          Define how to resolve User fields once. Whether you ask for the signed-in user or the
          author of a post, the query or relation returns a user ID. The same UserResolver takes it
          from there.
        </Translate>
      </p>
      <div className={styles.graphDemo}>
        <div className={styles.plan}>
          <div className={styles.queries}>
            <button type="button" aria-pressed={!viaPost} onClick={() => setViaPost(false)}>
              me
            </button>
            <button type="button" aria-pressed={viaPost} onClick={() => setViaPost(true)}>
              post.author
            </button>
          </div>
          <code aria-live="polite">
            {viaPost ? '{ post(id: "p1") { author { name } } }' : '{ me { name } }'}
          </code>
          <svg className={styles.graph} viewBox="0 0 400 224" aria-hidden="true">
            <g data-active={!viaPost}>
              <text x="18" y="50">
                me
              </text>
              <path d="M63 45H220L267 92H288m-7-5 7 5-7 5" />
            </g>
            <g data-active={viaPost}>
              <text x="18" y="176">
                post
              </text>
              <path d="M63 171H108m-7-5 7 5-7 5" />
              <rect x="109" y="113" width="108" height="98" />
              <path d="M109 145H217M217 193H250V131H288m-7-5 7 5-7 5" />
              <text x="122" y="135" fontWeight="700">
                Post
              </text>
              <text x="122" y="166">
                id
              </text>
              <text x="122" y="198">
                author
              </text>
            </g>
            <g data-active="true">
              <rect x="289" y="60" width="102" height="104" />
              <path d="M289 94H391" />
              <text x="302" y="83" fontWeight="700">
                User
              </text>
              <text x="302" y="117">
                id
              </text>
              <text x="302" y="148">
                name
              </text>
            </g>
          </svg>
          <div className={styles.ref} role="status">
            <code>
              {viaPost ? 'Post.author' : 'Query.me'} <span>→</span> ModelRef&lt;User&gt;{' '}
              <span>→</span> UserResolver.name
            </code>
          </div>
        </div>
        <div className={styles.source}>
          <div className={styles.file}>user.resolver.ts</div>
          <MDXContent>
            <GraphCode />
          </MDXContent>
        </div>
      </div>
      <Link className={styles.graphLink} to="/docs/graphql#code-first">
        <Translate id="home.graphLink">Explore GraphQL</Translate> →
      </Link>
    </section>
  );
}

const install = 'pnpm add @zeltjs/core @zeltjs/adapter-node';

function Install() {
  const [status, setStatus] = useState<'ready' | 'copied' | 'failed'>('ready');
  async function copy() {
    try {
      await navigator.clipboard.writeText(install);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }
  return (
    <section className={styles.install}>
      <div>
        <h2>
          <Translate id="home.node">Start with Node.js.</Translate>
        </h2>
        <div className={styles.terminal}>
          <code>{install}</code>
          <button type="button" onClick={copy} onBlur={() => setStatus('ready')} aria-live="polite">
            {status === 'copied' ? (
              <Translate id="home.copied">Copied</Translate>
            ) : (
              <Translate id="home.copy">Copy</Translate>
            )}
          </button>
        </div>
        {status === 'failed' && (
          <p role="alert">
            <Translate id="home.failed">Select the command and copy it manually.</Translate>
          </p>
        )}
        <Link to="/docs/getting-started/node">
          <Translate id="home.first">Build your first app</Translate> →
        </Link>
      </div>
      <svg viewBox="0 0 180 138" aria-hidden="true">
        <path
          d="M1 119H179M90 0V133M5 21H175"
          fill="none"
          stroke="currentColor"
          opacity=".4"
          strokeDasharray="3 4"
        />
        <path d="M35 119L90 21L145 119Z" fill="url(#hatch)" stroke="currentColor" />
        <path d="M35 119L90 21L90 119Z" fill="#ee5649" />
        <path d="M63 119L90 59L117 119Z" fill="var(--ifm-background-color)" />
        <path d="M69 119L90 72L111 119Z" fill="currentColor" />
        <path d="M81 5L90 21L99 5M2 119H178" fill="none" stroke="currentColor" strokeWidth="2" />
      </svg>
    </section>
  );
}

export default function Home() {
  const [route, setRoute] = useState('hello');
  const description = translate({
    id: 'home.description',
    message:
      'A TypeScript application framework for web APIs, background jobs, and CLI tools. Declare what your app needs. ZeltJS wires it together.',
  });
  return (
    <Layout description={description}>
      <main className={styles.page}>
        <header>
          <h1>
            <Translate id="home.headline">One blueprint.</Translate>{' '}
            <span>
              <Translate id="home.headlineEnd">Run anywhere.</Translate>
            </span>
          </h1>
          <p>{description}</p>
          <div className={styles.actions}>
            <Link to="/docs/getting-started/node">
              <Translate id="home.start">Get started</Translate> ↗
            </Link>
            <Link to="/docs/big-picture">
              <Translate id="home.how">How it works</Translate>
            </Link>
          </div>
          <TentDrawing />
        </header>
        <Structure route={route} />
        <Blueprint
          route={route}
          onRename={() => setRoute(route === 'hello' ? 'welcome' : 'hello')}
        />
        <Runtime route={route} />
        <GraphQLSection />
        <Install />
        <footer>
          <b>ZeltJS</b>
          <Link to="/docs">
            <Translate id="home.docs">Documentation</Translate>
          </Link>
          <Link to="https://github.com/zeltjs/benchmarks">
            <Translate id="home.bench">Benchmarks</Translate> ↗
          </Link>
          <Link to="https://github.com/zeltjs/zelt">GitHub ↗</Link>
        </footer>
      </main>
    </Layout>
  );
}
