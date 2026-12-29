-- For `npm run dev`, which signs you in as this person. It leaves a role you've changed alone.
INSERT OR IGNORE INTO people (email, role, changed_at, changed_by)
VALUES ('dev@localhost', 'owner', strftime('%Y-%m-%dT%H:%M:%fZ'), 'npm run dev');
