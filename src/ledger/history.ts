/** Reads the record of who changed what in the ledger. */
import { decimal } from './values.ts';

interface SavedChange {
  id: number;
  at: string;
  who: string;
  action: string;
  details: string;
}

export async function listChanges(
  db: D1Database,
  filter: {
    transaction_id?: string | undefined;
    action?: string | undefined;
    before_id?: number | undefined;
    limit: number;
  },
) {
  const { transaction_id = null, action = null, before_id = null, limit } = filter;
  const { results } = await db
    .prepare(
      `SELECT id, at, who, action, details FROM changes
       WHERE area = 'ledger' AND (?1 IS NULL OR details->>'$.id' = ?1 OR details->>'$.before.id' = ?1)
         AND (?2 IS NULL OR action = ?2) AND (?3 IS NULL OR id < ?3)
       ORDER BY id DESC LIMIT ?4`,
    )
    .bind(transaction_id, action, before_id, limit + 1)
    .all<SavedChange>();
  return {
    changes: results
      .slice(0, limit)
      .map((change) => ({ ...change, details: withAmounts(JSON.parse(change.details)) })),
    more: results.length > limit,
  };
}

/** Shows cents the way every other tool does, so 1234 isn't taken for $1,234. */
function withAmounts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withAmounts);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) =>
      key === 'cents' && typeof item === 'number'
        ? ['amount', decimal(item)]
        : [key, withAmounts(item)],
    ),
  );
}
