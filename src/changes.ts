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
  return db
    .prepare('INSERT INTO changes (at, who, action, details, area) VALUES (?, ?, ?, ?, ?)')
    .bind(new Date().toISOString(), who, action, JSON.stringify(details), area);
}
