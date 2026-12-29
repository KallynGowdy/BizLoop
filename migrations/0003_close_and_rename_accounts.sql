-- The day an account was closed. Empty while it's open.
ALTER TABLE accounts ADD COLUMN closed_on TEXT;

-- Part of the ID of each bank export row. It stays the same when the account is renamed, so
-- uploading the same days again still doesn't add them twice.
ALTER TABLE accounts ADD COLUMN export_key TEXT;
UPDATE accounts SET export_key = name;
CREATE UNIQUE INDEX accounts_export_key ON accounts (export_key);
