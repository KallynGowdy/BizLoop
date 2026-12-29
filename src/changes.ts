import type { Area } from './roles.ts';

/**
 * A statement that records who changed what. Put it in the same `batch` as the change,
 * so that one is never saved without the other.
 */
export function logChange(
  db: D1Database,
  who: string,
  action: string,
  details: unknown,
  area: Area = 'ledger',
): D1PreparedStatement {
  return logChanges(db, who, action, [details], area);
}

/** Records several changes of the same kind in one statement. */
export function logChanges(
  db: D1Database,
  who: string,
  action: string,
  details: unknown[],
  area: Area = 'ledger',
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO changes (at, who, action, details, area)
       SELECT ?, ?, ?, value, ? FROM json_each(?) ORDER BY key`,
    )
    .bind(
      new Date().toISOString(),
      who,
      action,
      area,
      // Each is saved as text, exactly as it's written here.
      JSON.stringify(details.map((item) => JSON.stringify(item))),
    );
}
