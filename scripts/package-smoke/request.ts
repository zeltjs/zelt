import assert from 'node:assert/strict';
import { hc } from 'hono/client';
import { app } from './app.ts';
import type { AppType } from './generated/app-type.js';

const runtime = await app.createRuntime();
try {
  const client = hc<AppType>('https://example.local', {
    fetch: (input: RequestInfo | URL, init?: RequestInit) =>
      runtime.http.fetch(new Request(input, init)),
  });
  const response = await client.smoke.$get();
  assert.equal(response.status, 200);
  const message: string = (await response.json()).message;
  assert.equal(message, 'Hello from Zelt');
} finally {
  await runtime.shutdown();
}
