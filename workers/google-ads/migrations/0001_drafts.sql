-- Changes that were checked with Google, and wait for someone to publish them.
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY,
  customer_id TEXT NOT NULL,
  summary TEXT NOT NULL,
  -- What was asked for, and what it would change, as they were when it was drafted.
  changes TEXT NOT NULL,
  before TEXT NOT NULL,
  -- Exactly what is sent to Google.
  operations TEXT NOT NULL,
  -- `unknown` means that Google's answer never arrived, so it may have been published.
  status TEXT NOT NULL CHECK (
    status IN ('draft', 'publishing', 'published', 'failed', 'unknown', 'discarded')
  ),
  result TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL
) STRICT;

-- Who changed what.
CREATE TABLE changes (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  who TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL
) STRICT;
