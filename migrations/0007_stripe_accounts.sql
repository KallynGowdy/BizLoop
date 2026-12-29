-- The business's own accounts in Stripe Treasury. They're separate from Assets:Stripe, which is
-- the balance that sales go to before they're paid out.
CREATE TABLE stripe_accounts (
  stripe_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  -- Empty until someone chooses it. It isn't imported before then.
  account TEXT REFERENCES accounts (name),
  -- Everything created before this moment is in the ledger, or never will be.
  read_to TEXT
) STRICT;
