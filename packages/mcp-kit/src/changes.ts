/**
 * A statement that records who changed what. Put it in the same `batch` as the change,
 * so that one is never saved without the other. Each Worker's database needs the
 * `changes` table from its first migration.
 */
export function logChange(
  db: D1Database,
  who: string,
  action: string,
  details: unknown,
): D1PreparedStatement {
  return db
    .prepare('INSERT INTO changes (at, who, action, details) VALUES (?, ?, ?, ?)')
    .bind(new Date().toISOString(), who, action, JSON.stringify(details));
}
