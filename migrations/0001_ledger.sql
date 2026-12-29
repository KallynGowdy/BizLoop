-- Amounts are whole cents of USD. Money coming into an account is positive.

CREATE TABLE accounts (
  name TEXT PRIMARY KEY,
  tax_category TEXT
) STRICT;

CREATE TABLE transactions (
  id TEXT PRIMARY KEY,
  date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  payee TEXT NOT NULL DEFAULT '',
  narration TEXT NOT NULL DEFAULT '',
  needs_review INTEGER NOT NULL CHECK (needs_review IN (0, 1)),
  -- What was unclear, if anything was.
  review TEXT,
  -- Where an imported transaction came from. Empty for one added by hand.
  import_id TEXT UNIQUE,
  -- The account it was imported from. Its amount there is a fact, so it can't be edited.
  source_account TEXT REFERENCES accounts (name),
  meta TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX transactions_date ON transactions (date);

CREATE TABLE postings (
  transaction_id TEXT NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  account TEXT NOT NULL REFERENCES accounts (name),
  cents INTEGER NOT NULL,
  -- The time a sale covers. The end date is the first day that isn't covered.
  service_start TEXT,
  service_end TEXT,
  PRIMARY KEY (transaction_id, position)
) STRICT, WITHOUT ROWID;
CREATE INDEX postings_account ON postings (account);

-- The first rule that matches picks a bank transaction's account.
CREATE TABLE rules (
  id INTEGER PRIMARY KEY,
  position REAL NOT NULL,
  match TEXT NOT NULL,
  direction TEXT CHECK (direction IN ('in', 'out')),
  account TEXT NOT NULL REFERENCES accounts (name)
) STRICT;

CREATE TABLE stripe_products (
  product_id TEXT PRIMARY KEY,
  account TEXT NOT NULL REFERENCES accounts (name)
) STRICT;

CREATE TABLE bank_connections (
  name TEXT PRIMARY KEY,
  encrypted_token TEXT NOT NULL,
  -- How far its transactions have been read.
  cursor TEXT
) STRICT;

CREATE TABLE bank_accounts (
  plaid_id TEXT PRIMARY KEY,
  connection TEXT NOT NULL REFERENCES bank_connections (name),
  name TEXT NOT NULL,
  mask TEXT,
  -- Empty until someone chooses it. Its bank isn't imported before then.
  account TEXT REFERENCES accounts (name)
) STRICT;

-- Every row of every bank export that's been uploaded.
CREATE TABLE export_rows (
  import_id TEXT PRIMARY KEY,
  account TEXT NOT NULL REFERENCES accounts (name),
  date TEXT NOT NULL,
  description TEXT NOT NULL,
  cents INTEGER NOT NULL
) STRICT;

-- Plaid transactions that were left out because an export had already added them.
CREATE TABLE export_matches (
  plaid_import_id TEXT PRIMARY KEY,
  export_import_id TEXT NOT NULL UNIQUE
) STRICT;

-- What Stripe and each bank said they held, to compare with the ledger.
CREATE TABLE reported_balances (
  source TEXT NOT NULL,
  account TEXT NOT NULL REFERENCES accounts (name),
  cents INTEGER,
  pending_cents INTEGER NOT NULL,
  checked_at TEXT NOT NULL,
  PRIMARY KEY (source, account)
) STRICT;

-- Things the importer noticed that a person has to handle.
CREATE TABLE attention (
  id INTEGER PRIMARY KEY,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT
) STRICT;

CREATE TABLE import_runs (
  id INTEGER PRIMARY KEY,
  finished_at TEXT NOT NULL,
  results TEXT NOT NULL
) STRICT;

CREATE TABLE import_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  held_until INTEGER NOT NULL
) STRICT;
INSERT INTO import_lock (id, held_until) VALUES (1, 0);

-- Who changed what, with what it was before.
CREATE TABLE changes (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  who TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL
) STRICT;
