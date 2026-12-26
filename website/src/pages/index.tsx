import Link from '@docusaurus/Link';
import Translate, { translate } from '@docusaurus/Translate';
import Layout from '@theme/Layout';
import MDXContent from '@theme/MDXContent';
import { useState } from 'react';
import Command from './_command.mdx';
import Greeter from './_greeter.mdx';
import Controller from './_hero-code.mdx';
import styles from './index.module.css';

const adapters = [
  ['Node.js', 'onNode', 'node'],
  ['Bun', 'onBun', 'bun'],
  ['Cloudflare Workers', 'onCloudflareWorkers', 'cloudflare-workers'],
  ['AWS Lambda', 'onLambda', 'lambda'],
  ['Electron', 'onElectron', 'electron'],
  ['tinyjs', 'onTinyjs', 'tinyjs'],
  ['txiki.js', 'onTxiki', 'txiki'],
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
          ZeltJS reads your controller before the server starts. The runtime, build plugins, and
          Studio all use the same route definition.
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
            <Translate id="home.studio">Find the handler and its dependencies.</Translate>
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

function Runtime() {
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
          Keep the controller and service unchanged. Each entry point picks an adapter and the
          configuration its platform needs.
        </Translate>
      </p>
      <div className={styles.adapters}>
        {adapters.map(([name, fn, slug]) => (
          <Link key={fn} to={`/docs/getting-started/${slug}`}>
            {name}
            <code>
              {fn}
              <span>(app)</span>
            </code>
          </Link>
        ))}
        <Link to="/docs/testing/e2e">
          <Translate id="home.test">In-process tests</Translate>
          <code>
            onTest<span>(app)</span>
          </code>
        </Link>
      </div>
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
        <Runtime />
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
