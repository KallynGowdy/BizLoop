# Ledger

Your business's double-entry books. It's the same idea as keeping
[Beancount](https://beancount.github.io/) files in a repository, but in a database that Claude
can work with.

- **Every day** it imports what's new from Stripe, Stripe Treasury and your banks, picks an account for each
  transaction by your rules, and saves a backup.
- **When it isn't sure**, it marks the transaction as needing review. Ask Claude to go
  through those with you.
- **Nothing is lost.** Imported transactions can't be deleted, what the bank or Stripe said
  can't be edited, and every change is recorded with who made it and what was there before.

It handles USD only.

## Settings

In the business's `settings` in `businesses.json`, set the date that business's books start (`START_DATE`) and its
time zone (`TIMEZONE`). Set `START_DATE` before the first import. If Stripe or a bank held money
before then, add an opening balance with `Equity:OpeningBalances` as the other side.

## Stripe

In the Stripe Dashboard, create a restricted key just for this. Give it **Read** access to
Balance, Balance transactions, Charges, Payment Intents, Invoices and Checkout Sessions, and
nothing else. Then, with your business's ID in place of `acme`:

```bash
npm run wrangler -- acme secret put STRIPE_RESTRICTED_KEY
```

Ask Claude to open an income account for each product you sell, and to set it as that Stripe
product's account. Sales of any other product need review.

On Cloudflare's free plan, a Worker can make only 50 outside requests each time it runs,
which is about a dozen sales. A bigger import stops partway, keeps what it has, and goes on from there
the next time.

### Bank accounts in Stripe Treasury

If Stripe pays out to a bank account that you opened in [Stripe Treasury](https://dashboard.stripe.com/treasury),
it's imported straight from Stripe. Don't connect it through Plaid too, or it's counted twice.

1. Also give the restricted key **Read** access to Stripe Treasury's financial accounts, transactions and received
   credits. Without the first, imports skip these accounts and say nothing until you've done step 2, which names
   what it couldn't read.
2. Ask Claude to list your Stripe accounts, and to open a ledger account for each one you use, such as
   `Assets:Bank:StripeChecking`.
3. In Stripe, choose that account for your payouts. BizLoop only reads from Stripe, so it can't do this.

`Assets:Stripe` is still the balance that sales go to first. A payout, or a transfer between two of your Stripe
accounts, goes through `Assets:Clearing:StripePayouts` on both sides, so it isn't income or spending. That account
returns to 0 once both sides arrive. Anything else, such as a bill you pay, gets its account by your rules, once
Stripe has finished it.

- **An account you haven't chosen a ledger account for** isn't imported. Once money moves through it, the import
  says so.
- **A transfer to or from another bank** goes through the same account. If that bank is connected too, ask Claude for a
  rule that sends its side to `Assets:Clearing:StripePayouts`. If it isn't in the ledger, change the account of the
  Stripe side, such as to `Equity:OwnerDraws`.

## Banks and cards

You need a [Plaid](https://dashboard.plaid.com) account. With your business's ID in
place of `acme`:

```bash
npm run wrangler -- acme secret put PLAID_CLIENT_ID
npm run wrangler -- acme secret put PLAID_SECRET
openssl rand -base64 32 | npm run wrangler -- acme secret put TOKEN_KEY
```

`PLAID_SECRET` is the **production** secret. `TOKEN_KEY` encrypts your banks' access tokens. If
it's lost, you'd have to connect each bank again.

Then ask Claude to connect your bank. It gives you a link to Plaid's sign-in page, and
afterwards asks which ledger account each bank account is. Plaid's free trial allows 10
connections, and deleting one doesn't give it back.

If a bank wants you to sign in again, ask Claude to **repair** the connection. Connecting it a
second time would import its transactions twice.

If you pay a card from a connected bank, both sides of the payment must go to
`Assets:Clearing:CardPayments`, or it's counted twice. Ask Claude to add a rule for the words
your bank and card use.

### CSV files

You can also add transactions from a file, without Plaid or along with it. Some banks don't send
everything to Plaid: Bluevine leaves out debit card purchases.

1. Download a CSV file of your transactions from your bank or card.
2. On the [dashboard](dashboard.md), open **Import**, and choose the account and the file.
3. Check the dates, the totals and the first few transactions. **Imported transactions can't be deleted**, so
   make sure it's the right account, and that money coming in isn't shown as going out.
4. Add them, and choose a category for any that don't have one.

Bluevine's export works as it is. Other files need the columns `Date`, `Description`, and `Amount` or
`Debit/Credit`, where money coming in is positive. `Debit` and `Credit` can also be two columns. Transactions
that are already in the ledger aren't added again, so include some days that you've already added.

Each file is kept in R2, under `exports/`.

## Uncategorized transactions

Imports pick an account by your rules. What no rule matches goes to `Income:Uncategorized` or
`Expenses:Uncategorized`. **Overview** says how many there are, and **Transactions → Only uncategorized** lists
them. Choose an account for one, or select several and set them all at once. To find ones that belong
together, search for part of the payee first.

If the same payee keeps coming back, ask Claude to add a rule for it. A rule is only for transactions
imported from then on.

## Balances

Each import also compares the ledger with what Stripe and each bank say they hold. A small
difference can go away by the next day. One that stays means something is missing, counted
twice or in the wrong account.

## Accounts

Accounts are the categories in your books, such as `Expenses:Hosting`. Ask Claude to open, rename or
close them, or to set the line of the tax report an expense goes on.

- **Renaming** changes the name in past transactions and reports too. It can't merge two accounts, or
  turn an expense into anything but an expense.
- **Closing** keeps the past and stops anything new. A bank, card or other balance has to be 0 first,
  and rules, Stripe products and bank connections have to stop using the account. You can reopen it.

A few accounts, such as `Assets:Stripe` and `Income:Refunds`, can't be renamed or closed, because
imports and reports depend on them.

## Questions

Ask things like "what did I spend with each company from March to May?" or "how much was hosting
each month?" The ledger adds up the answer itself, so Claude doesn't have to. You can also ask who
changed a transaction, and what it was before.

## Reports

Ask for a month or a year. Sales count in full on the day they're paid, and the monthly report
says how much of that is for later months. The tax report groups expenses by lines of Schedule C,
which is for a sole proprietor or a company with one owner that's taxed like one. Check it with
whoever prepares your taxes.

## Backups, and leaving

A copy of the whole ledger is saved in R2 every day, as `backups/<date>.beancount`. You can also
download it from `/ledger.beancount` on the Worker's address. Any Beancount tool can read it:

```bash
uvx --from beancount bean-check ledger.beancount
```
