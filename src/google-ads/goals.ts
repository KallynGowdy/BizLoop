/** What the marketing is for, and how it's going, measured by Google. */
import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import { addDays, daysBetween, localDate } from '../ledger/values.ts';
import { type Goal, type GoalStatus, METRICS, type Metric, type Progress } from './goal-types.ts';
import { GoogleAds } from './google.ts';

/** Each one can take two requests to Google, and a Worker can make only so many at once. */
const MOST = 20;

export interface GoalInput {
  description: string;
  metric?: Metric | undefined;
  target?: number | undefined;
  customer_id?: string | undefined;
  campaign_id?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

interface SavedGoal {
  id: string;
  description: string;
  metric: Metric | null;
  target_hundredths: number | null;
  customer_id: string | null;
  campaign_id: string | null;
  starts_on: string | null;
  ends_on: string | null;
  created_at: string;
  updated_at: string;
  updated_by: string;
}

export async function listGoals(env: Env): Promise<Goal[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM marketing_goals ORDER BY created_at, id',
  ).all<SavedGoal>();
  return Promise.all(
    results.map(async (goal) => {
      try {
        return present(goal, await measure(env, goal));
      } catch (error) {
        // The goal still counts when Google can't be asked.
        return present(goal, { error: error instanceof Error ? error.message : String(error) });
      }
    }),
  );
}

/** Adds a goal, or replaces all of the one with this ID. */
export async function setGoal(env: Env, who: string, given: GoalInput, id?: string): Promise<Goal> {
  const { description, metric, target, customer_id, campaign_id, from, to } = given;
  if ((metric === undefined) !== (target === undefined)) {
    throw new Error('metric and target go together');
  }
  if ((from === undefined) !== (to === undefined)) throw new Error('from and to go together');
  if (from && to && from > to) throw new Error('from must be before to');
  if ((metric || campaign_id) && !customer_id) {
    throw new Error('Say which ad account with customer_id. Use list_ad_accounts');
  }

  const db = env.DB;
  const before = id === undefined ? null : await findGoal(db, id);
  const now = new Date().toISOString();
  const goal: SavedGoal = {
    id: before?.id ?? crypto.randomUUID(),
    description,
    metric: metric ?? null,
    target_hundredths: target === undefined ? null : Math.round(target * 100),
    customer_id: customer_id ?? null,
    campaign_id: campaign_id ?? null,
    starts_on: from ?? null,
    ends_on: to ?? null,
    created_at: before?.created_at ?? now,
    updated_at: now,
    updated_by: who,
  };
  // Also finds out whether the ad account and campaign exist, before anything is saved.
  const progress = await measure(env, goal);
  if (!before) {
    const count = await db.prepare('SELECT COUNT(*) AS n FROM marketing_goals').first<number>('n');
    if ((count ?? 0) >= MOST) {
      throw new Error(`There are already ${MOST} goals. Delete one that's over first`);
    }
  }
  const columns = Object.keys(goal);
  await db.batch([
    db
      .prepare(
        `INSERT OR REPLACE INTO marketing_goals (${columns.join(', ')})
         VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .bind(...Object.values(goal)),
    logChange(db, who, 'set_marketing_goal', { before, after: goal }, 'google-ads'),
  ]);
  return present(goal, progress);
}

export async function deleteGoal(db: D1Database, who: string, id: string): Promise<void> {
  const before = await findGoal(db, id);
  await db.batch([
    db.prepare('DELETE FROM marketing_goals WHERE id = ?').bind(id),
    logChange(db, who, 'delete_marketing_goal', before, 'google-ads'),
  ]);
}

async function findGoal(db: D1Database, id: string): Promise<SavedGoal> {
  const goal = await db
    .prepare('SELECT * FROM marketing_goals WHERE id = ?')
    .bind(id)
    .first<SavedGoal>();
  if (!goal) throw new Error(`There's no goal ${id}`);
  return goal;
}

interface Measured {
  campaign?: { name?: string };
  customer?: { currencyCode?: string };
  metrics?: {
    costMicros?: string;
    clicks?: string;
    conversions?: number;
    conversionsValue?: number;
  };
}

/** How a goal is going, or null if it isn't about an ad account. */
async function measure(env: Env, goal: SavedGoal): Promise<Progress | null> {
  if (!goal.customer_id) return null;
  const today = localDate(new Date(), env.TIMEZONE);
  const month = today.slice(0, 7);
  const from = goal.starts_on ?? `${month}-01`;
  // No month has more than 31 days, so this lands in the next one.
  const to = goal.ends_on ?? addDays(`${addDays(`${month}-01`, 31).slice(0, 7)}-01`, -1);

  const google = new GoogleAds(env);
  const names = goal.campaign_id
    ? 'campaign.name, customer.currency_code'
    : 'customer.currency_code';
  const source = goal.campaign_id ? 'campaign' : 'customer';
  const only = goal.campaign_id ? [`campaign.id = ${goal.campaign_id}`] : [];
  const ask = async (fields: string, conditions: string[]): Promise<Measured | undefined> => {
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const query = `SELECT ${fields} FROM ${source}${where}`;
    return (await google.search(goal.customer_id ?? '', query, 1))[0];
  };

  const counting = goal.metric && from <= today;
  const measured = counting
    ? await ask(
        `${names}, metrics.cost_micros, metrics.clicks, metrics.conversions,
         metrics.conversions_value`,
        [...only, `segments.date BETWEEN '${from}' AND '${to < today ? to : today}'`],
      )
    : undefined;
  // Google can leave out what had no results, so this asks for it by itself.
  const found = measured ?? (await ask(names, only));
  if (!found) throw new Error(`There's no campaign ${goal.campaign_id} in this ad account`);

  const progress: Progress = {
    from,
    to,
    ...(found.campaign?.name && { campaign: found.campaign.name }),
    ...(found.customer?.currencyCode && { currency: found.customer.currencyCode }),
  };
  if (!goal.metric || !goal.target_hundredths) return progress;
  const value = counting ? hundredths(goal.metric, measured?.metrics ?? {}) : null;
  return {
    ...progress,
    value: value === null ? null : value / 100,
    status: judge(goal.metric, goal.target_hundredths, value, { from, to, today }),
  };
}

/** In hundredths, like the target. */
function hundredths(metric: Metric, metrics: NonNullable<Measured['metrics']>): number | null {
  const cents = Number(metrics.costMicros ?? 0) / 10_000;
  const conversions = metrics.conversions ?? 0;
  switch (metric) {
    case 'conversions':
      return Math.round(conversions * 100);
    case 'clicks':
      return Number(metrics.clicks ?? 0) * 100;
    case 'spend':
      return Math.round(cents);
    case 'cost_per_conversion':
      return conversions ? Math.round(cents / conversions) : null;
    case 'return_on_ad_spend':
      return cents ? Math.round(((metrics.conversionsValue ?? 0) * 10_000) / cents) : null;
  }
}

/** Compares a result with its target. A total is compared with an even pace up to today. */
export function judge(
  metric: Metric,
  target: number,
  value: number | null,
  { from, to, today }: { from: string; to: string; today: string },
): GoalStatus {
  if (today < from) return 'not_started';
  if (value === null) return 'no_data';
  const { aim, total } = METRICS[metric];
  const over = today > to;
  const reached = aim === 'at least' ? value >= target : value <= target;
  if (over) return reached ? 'met' : 'missed';
  if (!total) return reached ? 'on_track' : 'off_track';
  // What's counted can't go down again, so these are already settled.
  if (aim === 'at least' && reached) return 'met';
  if (aim === 'at most' && !reached) return 'missed';
  // Today isn't over, so it counts as a chance to spend but not yet as a chance to catch up.
  const passed = daysBetween(from, today) + (aim === 'at most' ? 1 : 0);
  const pace = (target * passed) / (daysBetween(from, to) + 1);
  return (aim === 'at least' ? value >= pace : value <= pace) ? 'on_track' : 'off_track';
}

function present(goal: SavedGoal, progress: Goal['progress']): Goal {
  const { target_hundredths, starts_on, ends_on, created_at: _, ...rest } = goal;
  return {
    ...rest,
    aim: goal.metric && METRICS[goal.metric].aim,
    target: target_hundredths === null ? null : target_hundredths / 100,
    from: starts_on,
    to: ends_on,
    progress,
  };
}
