/** Reads and writes the ledger. Every transaction it saves balances. */
import { UNCATEGORIZED, UNCATEGORIZED_EXPENSES, UNCATEGORIZED_INCOME } from './shared.ts';
import { isDate, sum } from './values.ts';

export const STRIPE = 'Assets:Stripe';
export const PAYOUTS = 'Assets:Clearing:StripePayouts';
export const SUSPENSE = 'Assets:Suspense';
export const SALES_TAX = 'Liabilities:SalesTax';
export const REFUNDS = 'Income:Refunds';
export const STRIPE_FEES = 'Expenses:StripeFees';
export const OWNER_PUT_IN = 'Equity:OwnerContributions';
export const OWNER_TOOK_OUT = 'Equity:OwnerDraws';
export { UNCATEGORIZED_EXPENSES, UNCATEGORIZED_INCOME };

/** Accounts that the code names, so they always have to exist and be open. */
export const IMPORTER_ACCOUNTS: ReadonlySet<string> = new Set([
  STRIPE,
  PAYOUTS,
  SUSPENSE,
  SALES_TAX,
  REFUNDS,
  STRIPE_FEES,
  OWNER_PUT_IN,
  OWNER_TOOK_OUT,
  UNCATEGORIZED_INCOME,
  UNCATEGORIZED_EXPENSES,
]);

export interface Posting {
  account: string;
  cents: number;
  service_start?: string | null;
  service_end?: string | null;
}

export interface NewTransaction {
  date: string;
  payee: string;
  narration: string;
  needs_review: boolean;
  review: string | null;
  import_id: string | null;
  source_account: string | null;
  meta: Record<string, string>;
  postings: Posting[];
}

export interface Transaction extends NewTransaction {
  id: string;
}

export interface Filter {
  ids?: string[] | undefined;
  from?: string | undefined;
  to?: string | undefined;
  account?: string | undefined;
  text?: string | undefined;
  needs_review?: boolean | undefined;
  /** Only ones with money in an Uncategorized account, or only ones without. */
  uncategorized?: boolean | undefined;
  limit?: number | undefined;
}

/** Statements that save transactions. Run them in one `batch`, so all are saved or none. */
export function insertTransactions(
  db: D1Database,
  transactions: (NewTransaction & { id?: string })[],
): D1PreparedStatement[] {
  for (const transaction of transactions) checkTransaction(transaction);
  const statements = [];
  // D1 limits how much one statement can hold, so they go in groups.
  for (let i = 0; i < transactions.length; i += 500) {
    const group = JSON.stringify(
      transactions.slice(i, i + 500).map((t) => ({ id: crypto.randomUUID(), ...t })),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO transactions
             (id, date, payee, narration, needs_review, review, import_id, source_account, meta)
           SELECT value->>'id', value->>'date', value->>'payee', value->>'narration',
             value->>'needs_review', value->>'review', value->>'import_id',
             value->>'source_account', value->'meta'
           FROM json_each(?)`,
        )
        .bind(group),
      db
        .prepare(
          `INSERT INTO postings
             (transaction_id, position, account, cents, service_start, service_end)
           SELECT t.value->>'id', p.key, p.value->>'account', p.value->>'cents',
             p.value->>'service_start', p.value->>'service_end'
           FROM json_each(?) t, json_each(t.value, '$.postings') p`,
        )
        .bind(group),
    );
  }
  return statements;
}

export function checkTransaction(transaction: NewTransaction): void {
  if (!isDate(transaction.date)) throw new Error(`"${transaction.date}" isn't a date`);
  if (transaction.postings.length < 2) throw new Error('A transaction needs at least two postings');
  if (!transaction.postings.every((p) => Number.isSafeInteger(p.cents))) {
    throw new Error('Amounts must be whole cents');
  }
  const left = sum(transaction.postings.map((p) => p.cents));
  if (left) throw new Error(`The postings must add up to 0, but they add up to ${left / 100}`);
}

export async function findTransactions(db: D1Database, filter: Filter): Promise<Transaction[]> {
  const conditions: string[] = [];
  const values: (string | number)[] = [];
  const add = (condition: string, ...given: (string | number)[]) => {
    conditions.push(condition);
    values.push(...given);
  };
  if (filter.ids !== undefined) {
    add('t.id IN (SELECT value FROM json_each(?))', JSON.stringify(filter.ids));
  }
  if (filter.from !== undefined) add('t.date >= ?', filter.from);
  if (filter.to !== undefined) add('t.date <= ?', filter.to);
  if (filter.needs_review !== undefined) add('t.needs_review = ?', Number(filter.needs_review));
  if (filter.account !== undefined) {
    add(
      `EXISTS (SELECT 1 FROM postings p WHERE p.transaction_id = t.id
         AND (p.account = ? OR substr(p.account, 1, ?) = ?))`,
      filter.account,
      filter.account.length + 1,
      `${filter.account}:`,
    );
  }
  if (filter.uncategorized !== undefined) {
    add(
      `${filter.uncategorized ? '' : 'NOT '}EXISTS (SELECT 1 FROM postings p
         WHERE p.transaction_id = t.id AND p.account IN (SELECT value FROM json_each(?)))`,
      JSON.stringify(UNCATEGORIZED),
    );
  }
  if (filter.text !== undefined) {
    add(`instr(lower(t.payee || ' ' || t.narration), lower(?)) > 0`, filter.text);
  }
  const { results } = await db
    .prepare(
      `SELECT t.*, (
         SELECT json_group_array(json_object('account', p.account, 'cents', p.cents,
           'service_start', p.service_start, 'service_end', p.service_end) ORDER BY p.position)
         FROM postings p WHERE p.transaction_id = t.id
       ) AS postings
       FROM transactions t
       ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
       ORDER BY t.date DESC, t.id LIMIT ?`,
    )
    .bind(...values, filter.limit ?? -1)
    .all<Omit<Transaction, 'needs_review' | 'postings' | 'meta'> & Record<string, string>>();
  return results.map((row) => ({
    ...row,
    needs_review: Boolean(row.needs_review),
    meta: JSON.parse(row.meta as string),
    postings: JSON.parse(row.postings as string),
  }));
}

export type Totals = Map<string, number>;

/** What each account changed by between two dates, counting both of them. */
export async function totalsBetween(
  db: D1Database,
  start: string | null,
  end: string,
): Promise<Totals> {
  const { results } = await db
    .prepare(
      `SELECT p.account, SUM(p.cents) AS cents FROM postings p
       JOIN transactions t ON t.id = p.transaction_id
       WHERE t.date >= ? AND t.date <= ? GROUP BY p.account ORDER BY p.account`,
    )
    .bind(start ?? '0000-00-00', end)
    .all<{ account: string; cents: number }>();
  return new Map(results.map((row) => [row.account, row.cents]));
}

/** Which of these import IDs the ledger already has. */
export async function knownImports(db: D1Database, ids: string[]): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      'SELECT import_id FROM transactions WHERE import_id IN (SELECT value FROM json_each(?))',
    )
    .bind(JSON.stringify(ids))
    .all<{ import_id: string }>();
  return new Set(results.map((row) => row.import_id));
}

/** Checks that accounts are open. A closed one is fine if it's in `used` already. */
export async function requireAccounts(
  db: D1Database,
  names: string[],
  used: string[] = [],
): Promise<void> {
  const { results } = await db
    .prepare('SELECT name, closed_on FROM accounts')
    .all<{ name: string; closed_on: string | null }>();
  const accounts = new Map(results.map((row) => [row.name, row.closed_on]));
  const missing = names.filter((name) => !accounts.has(name));
  if (missing.length) {
    throw new Error(`Not an account: ${missing.join(', ')}. Use list_accounts or open_account`);
  }
  const closed = names.filter((name) => accounts.get(name) && !used.includes(name));
  if (closed.length) {
    throw new Error(`Closed: ${closed.join(', ')}. Use another account, or reopen_account`);
  }
}
