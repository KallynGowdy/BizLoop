import { parseEmail } from '../src/roles.ts';

/**
 * The SQL statements that make someone an owner, whatever they were before. The first owner has to come from
 * outside the dashboard, and so does one who can let people in again if there's none left.
 * The first statement records it, because it needs the role from before.
 */
export function addOwner(written: string | undefined): string[] {
  const parsed = parseEmail(written);
  if (!parsed) throw new Error('Like: npm run owner -- acme you@example.com');
  const email = `'${parsed.replaceAll("'", "''")}'`;
  const now = "strftime('%Y-%m-%dT%H:%M:%fZ')";
  const before = `(SELECT role FROM people WHERE email = ${email})`;
  return [
    `INSERT INTO changes (at, who, action, details, area)
SELECT ${now}, 'npm run owner', iif(${before} IS NULL, 'add_person', 'change_role'),
  json_object('email', ${email}, 'before', ${before}, 'role', 'owner'), 'people'`,
    `INSERT INTO people (email, role, changed_at, changed_by)
VALUES (${email}, 'owner', ${now}, 'npm run owner')
ON CONFLICT (email) DO UPDATE
SET role = excluded.role, changed_at = excluded.changed_at, changed_by = excluded.changed_by`,
  ];
}
