/**
 * Turns Plaid's bank and card transactions into ledger transactions.
 *
 * Each connection has a cursor that marks how far it's been read. It's saved together
 * with the transactions, so neither can be saved without the other.
 */
import { fetchWithRetry } from '@bizloop/mcp-kit';
import { insertTransactions } from './books.ts';
import type { Env } from './env.ts';
import { dropExported } from './exports.ts';
import { bankTransaction, loadRules } from './rules.ts';
import { decrypt } from './secrets.ts';
import { addDays, decimal, localDate, money } from './values.ts';

const HOSTS: Record<string, string> = {
  sandbox: 'https://sandbox.plaid.com',
  production: 'https://production.plaid.com',
};
const API_VERSION = '2020-09-14';
const PAGE_SIZE = 500; // the most Plaid allows, so changes mid-read are less likely
const MAX_RESTARTS = 5;
const PENDING_DAYS = 30;
/** Plaid gives what's owed on these as a positive balance. */
const OWED = new Set(['credit', 'loan']);

export class PlaidError extends Error {
  constructor(readonly code: string) {
    super(
      code === 'ITEM_LOGIN_REQUIRED'
        ? 'The bank wants you to sign in again. Use connect_bank with repair (ITEM_LOGIN_REQUIRED)'
        : `Plaid refused the request (${code})`,
    );
  }
}

export interface PlaidAccount {
  account_id: string;
  name: string;
  mask: string | null;
  type: string;
  balances: { current: number | null };
}

interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code: string | null;
  date: string;
  pending: boolean;
  merchant_name?: string | null;
  name: string;
}

interface Page {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string }[];
  next_cursor: string;
  has_more: boolean;
}

export type PlaidPost = <T>(
  path: string,
  body: Record<string, unknown>,
  attempts?: number,
) => Promise<T>;

export function plaidIsSetUp(env: Env): boolean {
  return Boolean(env.PLAID_CLIENT_ID && env.PLAID_SECRET && env.TOKEN_KEY);
}

export function plaidClient(env: Env): PlaidPost {
  const { PLAID_CLIENT_ID: id, PLAID_SECRET: secret, PLAID_ENV } = env;
  const host = HOSTS[PLAID_ENV];
  if (!id || !secret || !host || !env.TOKEN_KEY) {
    throw new Error("Plaid isn't set up. See docs/ledger.md");
  }
  return async (path, body, attempts) => {
    const response = await fetchWithRetry(
      host + path,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PLAID-CLIENT-ID': id,
          'PLAID-SECRET': secret,
          'Plaid-Version': API_VERSION,
        },
        body: JSON.stringify(body),
      },
      attempts,
    );
    const result = await response.json<{ error_code?: string }>().catch(() => null);
    if (!response.ok || !result) {
      throw new PlaidError(result?.error_code ?? `HTTP_${response.status}`);
    }
    return result as never;
  };
}

/** Imports what's new from one connection, and returns how much that was. */
export async function importBank(env: Env, connection: string): Promise<number> {
  const db = env.DB;
  const post = plaidClient(env);
  const saved = await db
    .prepare('SELECT encrypted_token, cursor FROM bank_connections WHERE name = ?')
    .bind(connection)
    .first<{ encrypted_token: string; cursor: string | null }>();
  if (!saved) throw new Error(`There's no bank connection named ${connection}`);
  const token = await decrypt(env.TOKEN_KEY ?? '', connection, saved.encrypted_token);

  const pages = await readPages(post, token, saved.cursor);
  // The pages list only accounts that have transactions in them.
  const { accounts } = await post<{ accounts: PlaidAccount[] }>('/accounts/get', {
    access_token: token,
  });
  const names = await accountNames(db, connection, accounts);
  const accountOf = (transaction: PlaidTransaction): string => {
    const name = names.get(transaction.account_id);
    if (!name) throw new Error('A transaction is from an account Plaid no longer lists');
    return name;
  };

  const latest = new Map<string, PlaidTransaction>();
  const modified = new Set<string>();
  const removed = new Set<string>();
  for (const page of pages) {
    for (const transaction of [...page.added, ...page.modified]) {
      latest.set(transaction.transaction_id, transaction);
      removed.delete(transaction.transaction_id);
    }
    for (const transaction of page.modified) modified.add(transaction.transaction_id);
    for (const transaction of page.removed) {
      latest.delete(transaction.transaction_id);
      removed.add(transaction.transaction_id);
    }
  }

  const existing = await importedChanges(db, [...latest.keys(), ...removed]);
  const attention: string[] = [];
  const fresh: PlaidTransaction[] = [];
  for (const [id, transaction] of latest) {
    const before = existing.get(id);
    if (!before) {
      // A pending transaction comes back, with a new ID, once it posts.
      if (!transaction.pending && transaction.date >= env.START_DATE) fresh.push(transaction);
    } else if (modified.has(id)) {
      const cents = change(transaction);
      if (before.date !== transaction.date || before.cents !== cents) {
        attention.push(
          `${before.date}: the bank changed plaid:${id} from ${money(before.cents)} on ` +
            `${before.date} to ${money(cents)} on ${transaction.date}. If that's right, add a ` +
            'transaction for the difference.',
        );
      }
    }
  }
  for (const id of removed) {
    const before = existing.get(id);
    if (before) {
      attention.push(
        `${before.date}: the bank removed plaid:${id}. If it didn't happen, add a transaction ` +
          'that reverses it.',
      );
    }
  }

  const foreign = fresh.filter((transaction) => transaction.iso_currency_code !== 'USD').length;
  if (foreign) throw new Error(`${foreign} transaction(s) aren't in USD`);
  fresh.sort(
    (a, b) => a.date.localeCompare(b.date) || a.transaction_id.localeCompare(b.transaction_id),
  );
  const rules = await loadRules(db);
  const converted = fresh.map((transaction) =>
    bankTransaction(rules, {
      import_id: `plaid:${transaction.transaction_id}`,
      date: transaction.date,
      cents: change(transaction),
      payee: tidy(transaction.merchant_name),
      narration: tidy(transaction.name),
      account: accountOf(transaction),
      review:
        Math.abs(transaction.amount * 100 + change(transaction)) > 1e-4
          ? `Rounded to the cent from ${transaction.amount}`
          : null,
    }),
  );
  const { transactions, statements } = await dropExported(db, converted);

  // The cursor is empty while Plaid is still getting a connection's first transactions.
  const cursor = pages.at(-1)?.next_cursor || null;
  const now = new Date().toISOString();
  await db.batch([
    ...insertTransactions(db, transactions),
    ...statements,
    ...attention.map((message) =>
      db.prepare('INSERT INTO attention (message, created_at) VALUES (?, ?)').bind(message, now),
    ),
    db.prepare('UPDATE bank_connections SET cursor = ? WHERE name = ?').bind(cursor, connection),
  ]);
  if (cursor) await saveBalances(env, post, token, connection, accounts, names);
  return transactions.length;
}

/**
 * Every page of changes since `cursor`. If anything changes while they're being read,
 * Plaid requires starting over from the first page.
 */
async function readPages(post: PlaidPost, token: string, cursor: string | null): Promise<Page[]> {
  for (let restart = 0; restart < MAX_RESTARTS; restart++) {
    const pages: Page[] = [];
    let position = cursor;
    try {
      do {
        const page = await post<Page>('/transactions/sync', {
          access_token: token,
          count: PAGE_SIZE,
          ...(position ? { cursor: position } : {}),
        });
        pages.push(page);
        position = page.next_cursor;
      } while (pages.at(-1)?.has_more);
      return pages;
    } catch (error) {
      const code = error instanceof PlaidError ? error.code : '';
      if (code !== 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') throw error;
    }
  }
  throw new Error('Its transactions kept changing while they were being read');
}

/** The ledger account for each bank account. Every one must have been chosen. */
async function accountNames(
  db: D1Database,
  connection: string,
  accounts: PlaidAccount[],
): Promise<Map<string, string>> {
  await db.batch(saveBankAccounts(db, connection, accounts));
  const { results } = await db
    .prepare('SELECT plaid_id, account FROM bank_accounts WHERE connection = ?')
    .bind(connection)
    .all<{ plaid_id: string; account: string | null }>();
  const names = new Map(results.map((row) => [row.plaid_id, row.account]));
  const chosen = new Map<string, string>();
  for (const { account_id, mask } of accounts) {
    const name = names.get(account_id);
    if (!name) {
      throw new Error(
        `The account ending in ${mask ?? 'unknown digits'} has no ledger account. ` +
          'Choose one with set_bank_account',
      );
    }
    chosen.set(account_id, name);
  }
  return chosen;
}

/** Records a connection's accounts, keeping any ledger account that's been chosen. */
export function saveBankAccounts(
  db: D1Database,
  connection: string,
  accounts: PlaidAccount[],
): D1PreparedStatement[] {
  return accounts.map((account) =>
    db
      .prepare(
        `INSERT INTO bank_accounts (plaid_id, connection, name, mask) VALUES (?, ?, ?, ?)
         ON CONFLICT (plaid_id) DO UPDATE SET name = excluded.name, mask = excluded.mask`,
      )
      .bind(account.account_id, connection, account.name, account.mask),
  );
}

async function importedChanges(
  db: D1Database,
  ids: string[],
): Promise<Map<string, { date: string; cents: number }>> {
  const { results } = await db
    .prepare(
      `SELECT substr(t.import_id, 7) AS id, t.date, SUM(p.cents) AS cents FROM transactions t
       JOIN postings p ON p.transaction_id = t.id AND p.account = t.source_account
       WHERE t.import_id IN (SELECT 'plaid:' || value FROM json_each(?)) GROUP BY t.id`,
    )
    .bind(JSON.stringify(ids))
    .all<{ id: string; date: string; cents: number }>();
  return new Map(results.map((row) => [row.id, row]));
}

async function saveBalances(
  env: Env,
  post: PlaidPost,
  token: string,
  connection: string,
  accounts: PlaidAccount[],
  names: Map<string, string>,
): Promise<void> {
  const today = localDate(new Date(), env.TIMEZONE);
  const pending = new Map<string, number>();
  for (let offset = 0; ; ) {
    const page = await post<{ transactions: PlaidTransaction[]; total_transactions: number }>(
      '/transactions/get',
      {
        access_token: token,
        start_date: addDays(today, -PENDING_DAYS),
        end_date: today,
        options: { count: PAGE_SIZE, offset },
      },
    );
    for (const transaction of page.transactions.filter((t) => t.pending)) {
      const id = transaction.account_id;
      pending.set(id, (pending.get(id) ?? 0) + change(transaction));
    }
    offset += page.transactions.length;
    if (!page.transactions.length || offset >= page.total_transactions) break;
  }

  // Two bank accounts can share a ledger account.
  const totals = new Map<string, { cents: number | null; pending: number }>();
  for (const account of accounts) {
    const name = names.get(account.account_id) as string;
    const { current } = account.balances;
    const held = current === null ? null : Math.round(current * 100);
    const cents = held !== null && OWED.has(account.type) ? 0 - held : held;
    const before = totals.get(name) ?? { cents: 0, pending: 0 };
    totals.set(name, {
      cents: cents === null || before.cents === null ? null : before.cents + cents,
      pending: before.pending + (pending.get(account.account_id) ?? 0),
    });
  }
  const source = `plaid:${connection}`;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM reported_balances WHERE source = ?').bind(source),
    ...[...totals].map(([name, total]) =>
      env.DB.prepare(
        `INSERT INTO reported_balances (source, account, cents, pending_cents, checked_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(source, name, total.cents, total.pending, new Date().toISOString()),
    ),
  ]);
}

export interface BalanceCheck {
  account: string;
  ledger: string;
  reported: string | null;
  matches: boolean | null;
  difference: string | null;
  checked_at: string;
}

/** Compares the ledger with what Stripe and each bank last reported. */
export async function checkBalances(db: D1Database): Promise<BalanceCheck[]> {
  const { results } = await db
    .prepare(
      `SELECT r.account, MIN(r.checked_at) AS checked_at, SUM(r.pending_cents) AS pending,
         CASE WHEN COUNT(r.cents) = COUNT(*) THEN SUM(r.cents) END AS reported,
         (SELECT COALESCE(SUM(p.cents), 0) FROM postings p WHERE p.account = r.account) AS ledger
       FROM reported_balances r GROUP BY r.account`,
    )
    .all<{
      account: string;
      checked_at: string;
      pending: number;
      reported: number | null;
      ledger: number;
    }>();
  return results.map(({ account, checked_at, pending, reported, ledger }) => {
    const difference = reported === null ? null : ledger - reported;
    // Some banks count pending transactions in the balance and some don't. The ledger
    // never has them, so either way of counting is a match.
    const matches = difference === null ? null : difference === 0 || difference === -pending;
    return {
      account,
      ledger: decimal(ledger),
      reported: reported === null ? null : decimal(reported),
      matches,
      difference: difference === null || matches ? null : decimal(difference),
      checked_at,
    };
  });
}

/** What a transaction does to its account, in cents. Plaid's sign is the opposite. */
function change(transaction: PlaidTransaction): number {
  // Subtracting from 0 avoids a -0.
  return 0 - Math.round(transaction.amount * 100);
}

function tidy(text: string | null | undefined): string {
  return (text ?? '').split(/\s+/).filter(Boolean).join(' ');
}
