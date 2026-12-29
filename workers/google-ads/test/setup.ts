import { applyD1Migrations, reset } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, vi } from 'vitest';

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  // Every test has to say what the network answers.
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('A test used the network'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});
