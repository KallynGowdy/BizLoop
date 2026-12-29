-- The importer needs the accounts marked *. The rest are a starting point.
-- Tax categories are lines of the 2026 Schedule C.
INSERT INTO accounts (name, tax_category) VALUES
  ('Assets:Bank:Checking', NULL),
  ('Assets:Stripe', NULL), -- *
  ('Assets:Clearing:StripePayouts', NULL), -- *
  ('Assets:Clearing:CardPayments', NULL),
  ('Assets:Suspense', NULL), -- *
  ('Liabilities:CreditCard', NULL),
  ('Liabilities:SalesTax', NULL), -- *
  ('Equity:OpeningBalances', NULL),
  ('Equity:OwnerContributions', NULL), -- *
  ('Equity:OwnerDraws', NULL), -- *
  ('Income:Sales', NULL),
  ('Income:Refunds', NULL), -- *
  ('Income:Uncategorized', NULL), -- *
  ('Expenses:StripeFees', 'Line 10: Commissions and fees'), -- *
  ('Expenses:Advertising', 'Line 8: Advertising'),
  ('Expenses:Hosting', 'Line 27b: Other expenses'),
  ('Expenses:Software', 'Line 27b: Other expenses'),
  ('Expenses:Professional', 'Line 17: Legal and professional services'),
  ('Expenses:TaxesAndLicenses', 'Line 23: Taxes and licenses'),
  ('Expenses:Uncategorized', NULL); -- *

INSERT INTO rules (position, match, direction, account) VALUES
  (1, 'google.*ads', NULL, 'Expenses:Advertising'),
  (2, 'stripe', 'in', 'Assets:Clearing:StripePayouts');
