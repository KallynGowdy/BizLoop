/** Runs every import, and backs the ledger up. */

import type { Env } from '../env.ts';
import { exportBeancount } from './beancount.ts';
import { importExports } from './exports.ts';
import { importBank, plaidIsSetUp } from './plaid.ts';
import { importStripe } from './stripe.ts';
import { localDate } from './values.ts';

const LOCK_MS = 15 * 60 * 1000;
const BACKUP_YEARS = 5;

export interface ImportResult {
  source: string;
  added: number;
  error?: string;
}

/** Imports from each source. If one fails, the others still run. */
export async function runImport(env: Env): Promise<ImportResult[]> {
  return withLock(env.DB, async () => {
    const results: ImportResult[] = [];
    const run = async (source: string, load: () => Promise<number>) => {
      try {
        results.push({ source, added: await load() });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({ source, added: 0, error: message });
      }
    };
    const key = env.STRIPE_RESTRICTED_KEY;
    if (key) await run('stripe', () => importStripe(env, key));
    if (plaidIsSetUp(env)) {
      const { results: banks } = await env.DB.prepare(
        'SELECT name FROM bank_connections ORDER BY name',
      ).all<{ name: string }>();
      for (const { name } of banks) await run(`plaid:${name}`, () => importBank(env, name));
    }
    // Last, so that it can see what Plaid just added.
    await run('exports', () => importExports(env.DB, env.START_DATE));
    await env.DB.prepare('INSERT INTO import_runs (finished_at, results) VALUES (?, ?)')
      .bind(new Date().toISOString(), JSON.stringify(results))
      .run();
    return results;
  });
}

/** Saves a copy of the ledger in R2, one for each day, and returns its name. */
export async function backUp(env: Env): Promise<string> {
  const name = `backups/${localDate(new Date(), env.TIMEZONE)}.beancount`;
  await env.FILES.put(name, await exportBeancount(env));
  return name;
}

/** Deletes backups from more than 5 years ago, by the date in their names. */
export async function deleteOldBackups(env: Env): Promise<void> {
  const today = localDate(new Date(), env.TIMEZONE);
  const oldest = `${Number(today.slice(0, 4)) - BACKUP_YEARS}${today.slice(4)}`;
  // R2 lists names in order, so the oldest are on the first page. Any more go the next day.
  const { objects } = await env.FILES.list({ prefix: 'backups/' });
  const old = objects
    .map(({ key }) => key)
    .filter((key) => {
      const date = /^backups\/(\d{4}-\d{2}-\d{2})\.beancount$/.exec(key)?.[1];
      return date !== undefined && date < oldest;
    });
  if (old.length) await env.FILES.delete(old);
}

/**
 * Keeps two imports from running at once. Both could decide that the same bank export
 * row is missing. The lock runs out by itself in case a run is cut short.
 */
export async function withLock<T>(db: D1Database, work: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const until = now + LOCK_MS;
  const { meta } = await db
    .prepare('UPDATE import_lock SET held_until = ? WHERE id = 1 AND held_until < ?')
    .bind(until, now)
    .run();
  if (!meta.changes) throw new Error('An import is already running. Try again in a few minutes');
  try {
    return await work();
  } finally {
    await db
      .prepare('UPDATE import_lock SET held_until = 0 WHERE id = 1 AND held_until = ?')
      .bind(until)
      .run();
  }
}
