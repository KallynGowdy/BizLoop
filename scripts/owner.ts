import { parseEmail } from '../src/roles.ts';

/**
 * The SQL that makes someone an owner, whatever they were before. The first owner has to come from
 * outside the dashboard, and so does one who can let people in again if there's none left.
 */
export function addOwner(written: string | undefined): string {
  const email = parseEmail(written);
  if (!email) throw new Error('Like: npm run owner -- acme you@example.com');
  return `INSERT INTO people (email, role, changed_at, changed_by)
VALUES ('${email.replaceAll("'", "''")}', 'owner', strftime('%Y-%m-%dT%H:%M:%fZ'), 'npm run owner')
ON CONFLICT (email) DO UPDATE
SET role = excluded.role, changed_at = excluded.changed_at, changed_by = excluded.changed_by`;
}
