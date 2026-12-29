-- What the marketing is for. Whoever plans ads, a person or an app, works toward these.
CREATE TABLE marketing_goals (
  id TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  -- Empty if it's only in words.
  metric TEXT CHECK (
    metric IN ('conversions', 'clicks', 'spend', 'cost_per_conversion', 'return_on_ad_spend')
  ),
  -- In hundredths, so money is in whole cents.
  target_hundredths INTEGER CHECK (target_hundredths > 0),
  customer_id TEXT,
  -- Empty means the whole ad account.
  campaign_id TEXT,
  -- Both are empty if it's for each calendar month.
  starts_on TEXT,
  ends_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  CHECK ((metric IS NULL) = (target_hundredths IS NULL)),
  CHECK ((starts_on IS NULL) = (ends_on IS NULL)),
  CHECK (customer_id IS NOT NULL OR (metric IS NULL AND campaign_id IS NULL))
) STRICT;
