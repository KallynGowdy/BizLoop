import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, vi } from 'vitest';

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.prepare(
    `INSERT INTO people (email, role, changed_at, changed_by) VALUES
       ('owner@example.com', 'owner', '2026-01-01T00:00:00.000Z', 'test'),
       ('accountant@example.com', 'accountant', '2026-01-01T00:00:00.000Z', 'test'),
       ('marketing@example.com', 'marketing', '2026-01-01T00:00:00.000Z', 'test'),
       ('reader@example.com', 'read-only', '2026-01-01T00:00:00.000Z', 'test')`,
  ).run();
  // Every test has to say what the network answers.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('A test used the network'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});
