import { Config } from '@zeltjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { app } from '../app';
import { DatabaseConfig } from '../db/drizzle.service';

@Config
class TestDatabaseConfig extends DatabaseConfig {
  override get path(): string {
    return ':memory:';
  }
}

type Todo = { id: number; title: string; completed: boolean };

let readyApp: Awaited<ReturnType<typeof app.createRuntime>>;
let httpFetch: (request: Request) => Promise<Response>;

beforeAll(async () => {
  readyApp = await app.createRuntime({ configs: [TestDatabaseConfig] });
  httpFetch = readyApp.http.fetch;
});

const appFetch = (input: RequestInfo | URL, init?: RequestInit) =>
  httpFetch(new Request(input, init));

const baseUrl = 'https://example.local';

describe('TodoController (e2e)', () => {
  afterAll(async () => {
    await readyApp.shutdown();
  });

  describe('POST /todos', () => {
    it('creates a todo', async () => {
      const res = await appFetch(`${baseUrl}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Buy milk' }),
      });

      expect(res.status).toBe(201);
      const body: Todo = await res.json();
      expect(body).toMatchObject({ title: 'Buy milk', completed: false });
    });
  });

  describe('GET /todos', () => {
    it('lists all todos', async () => {
      const res = await appFetch(`${baseUrl}/todos`);

      expect(res.status).toBe(200);
      const body: Todo[] = await res.json();
      expect(Array.isArray(body)).toBe(true);
    });
  });

  describe('GET /todos/:id', () => {
    it('gets a todo by id', async () => {
      const createRes = await appFetch(`${baseUrl}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Test todo' }),
      });
      const created: Todo = await createRes.json();

      const res = await appFetch(`${baseUrl}/todos/${created.id}`);

      expect(res.status).toBe(200);
      const body: Todo = await res.json();
      expect(body.title).toBe('Test todo');
    });

    it('returns 404 for non-existent todo', async () => {
      const res = await appFetch(`${baseUrl}/todos/99999`);
      expect(res.status).toBe(404);
    });
  });

  describe('PATCH /todos/:id', () => {
    it('updates a todo', async () => {
      const createRes = await appFetch(`${baseUrl}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Original title' }),
      });
      const created: Todo = await createRes.json();

      const res = await appFetch(`${baseUrl}/todos/${created.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Updated title', completed: true }),
      });

      expect(res.status).toBe(200);
      const body: Todo = await res.json();
      expect(body.title).toBe('Updated title');
      expect(body.completed).toBe(true);
    });
  });

  describe('DELETE /todos/:id', () => {
    it('deletes a todo', async () => {
      const createRes = await appFetch(`${baseUrl}/todos`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'To be deleted' }),
      });
      const created: Todo = await createRes.json();

      const res = await appFetch(`${baseUrl}/todos/${created.id}`, {
        method: 'DELETE',
      });
      expect(res.status).toBe(204);

      const getRes = await appFetch(`${baseUrl}/todos/${created.id}`);
      expect(getRes.status).toBe(404);
    });
  });
});
