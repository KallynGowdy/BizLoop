/**
 * Every change to an ad account is drafted first and published separately, so a person
 * can see exactly what will happen in between.
 */
import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import type { Change } from './change-types.ts';
import { readBefore, toOperations } from './changes.ts';
import { GoogleAds, GoogleRefusal, type Operation, type Row } from './google.ts';

interface SavedDraft {
  id: number;
  customer_id: string;
  summary: string;
  changes: string;
  before: string;
  operations: string;
  status: string;
  result: string | null;
  created_at: string;
  created_by: string;
}

export interface Draft extends Omit<SavedDraft, 'changes' | 'before' | 'operations'> {
  changes: Change[];
  before: Row[];
}

export async function createDraft(
  env: Env,
  who: string,
  customerId: string,
  summary: string,
  changes: Change[],
): Promise<Draft> {
  const google = new GoogleAds(env);
  const before = await readBefore(google, customerId, changes);
  const limit = Number(env.MAX_DAILY_BUDGET);
  const operations = changes.flatMap((item, index) =>
    toOperations(customerId, item, before[index] as Row, limit, index),
  );
  await google.validate(customerId, operations);
  const saved = await env.DB.prepare(
    `INSERT INTO ad_drafts
       (customer_id, summary, changes, before, operations, status, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, 'draft', ?, ?) RETURNING *`,
  )
    .bind(
      customerId,
      summary,
      JSON.stringify(changes),
      JSON.stringify(before),
      JSON.stringify(operations),
      new Date().toISOString(),
      who,
    )
    .first<SavedDraft>();
  if (!saved) throw new Error("The draft couldn't be saved");
  return present(saved);
}

export async function listDrafts(db: D1Database, all: boolean): Promise<Draft[]> {
  const { results } = await db
    .prepare(
      `SELECT * FROM ad_drafts ${all ? '' : `WHERE status IN ('draft', 'publishing', 'unknown')`}
       ORDER BY id DESC LIMIT 50`,
    )
    .all<SavedDraft>();
  return results.map(present);
}

export async function publishDraft(env: Env, who: string, id: number): Promise<string[]> {
  const db = env.DB;
  const google = new GoogleAds(env);
  const draft = await db
    .prepare('SELECT * FROM ad_drafts WHERE id = ?')
    .bind(id)
    .first<SavedDraft>();
  if (!draft) throw new Error(`There's no draft ${id}`);
  if (draft.status !== 'draft') throw new Error(`Draft ${id} can't be published: ${draft.status}`);

  const now = await readBefore(google, draft.customer_id, JSON.parse(draft.changes));
  if (JSON.stringify(now) !== draft.before) {
    throw new Error(
      'Nothing was published: the ad account has changed since this was drafted. Discard it and ' +
        'draft it again',
    );
  }
  // Only one request can win this, so a draft is never published twice.
  const claimed = await db
    .prepare(`UPDATE ad_drafts SET status = 'publishing' WHERE id = ? AND status = 'draft'`)
    .bind(id)
    .run();
  if (!claimed.meta.changes) throw new Error(`Draft ${id} is already being published`);

  const finish = (status: string, result: string) =>
    db.batch([
      db
        .prepare('UPDATE ad_drafts SET status = ?, result = ? WHERE id = ?')
        .bind(status, result, id),
      logChange(db, who, 'publish_ad_draft', { id, status, result }, 'google-ads'),
    ]);
  let changed: string[];
  try {
    changed = await google.mutate(draft.customer_id, JSON.parse(draft.operations) as Operation[]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof GoogleRefusal) {
      await finish('failed', message);
      throw new Error(`Nothing was published. ${message}`);
    }
    await finish('unknown', message);
    throw new Error(
      `Google's answer didn't arrive, so this may or may not have been published. Check the ` +
        `account before drafting it again. ${message}`,
    );
  }
  await finish('published', JSON.stringify(changed));
  return changed;
}

export async function discardDraft(db: D1Database, who: string, id: number): Promise<void> {
  const status = await db
    .prepare('SELECT status FROM ad_drafts WHERE id = ?')
    .bind(id)
    .first<string>('status');
  if (!status || !['draft', 'publishing', 'unknown'].includes(status)) {
    throw new Error(`There's no draft ${id} waiting to be published`);
  }
  await db.batch([
    // The same status as above, in case it was published in between.
    db
      .prepare(`UPDATE ad_drafts SET status = 'discarded' WHERE id = ? AND status = ?`)
      .bind(id, status),
    logChange(db, who, 'discard_ad_draft', { id, before: status }, 'google-ads'),
  ]);
}

function present({ operations: _, changes, before, ...draft }: SavedDraft): Draft {
  return { ...draft, changes: JSON.parse(changes), before: JSON.parse(before) };
}
