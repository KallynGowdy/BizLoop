-- Who can use this business, and with which role. Owners change it in the dashboard, and
-- `npm run owner` adds the first one. Emails are in lowercase.
CREATE TABLE people (
  email TEXT PRIMARY KEY CHECK (email = lower(email)),
  -- One of `ROLES` in src/roles.ts. Any other gives no access.
  role TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL
) STRICT;
