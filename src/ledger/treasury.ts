/**
 * Imports the business's own bank accounts in Stripe Treasury, which Stripe calls financial
 * accounts.
 *
 * Money that moves between them, or to or from the Stripe balance, goes through the same
 * clearing account on both sides. Each side cancels the other out, so it's never counted as
 * income or spending. Everything else gets its account by rule, like at any other bank.
 */

import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import {
  IMPORTER_ACCOUNTS,
  insertTransactions,
  knownImports,
  type NewTransaction,
  PAYOUTS,
  requireAccounts,
  STRIPE_FEES,
} from './books.ts';
import { bankTransaction, loadRules, type Rule } from './rules.ts';
import { type Get, listV2, StripeError, stripeClient } from './stripe-api.ts';
import { addDays, chunks, decimal, localDate } from './values.ts';

const PATH = '/v2/money_management';
/** A transaction made this long before the books start could still post after they do. */
const EARLY_DAYS = 30;
/** How far each run looks back, in case a transaction showed up late. */
const OVERLAP_MS = 7 * 86_400_000;
/** How many are saved at a time, oldest first, so a run that's cut short can go on. */
const SAVE_EVERY = 10;

/** `category` -> the other side, and a description. Received credits are separate. */
const CATEGORIES: Record<string, [string, string]> = {
  outbound_transfer: [PAYOUTS, 'Transfer to another account'],
  outbound_transfer_reversal: [PAYOUTS, 'Transfer returned'],
  inbound_transfer: [PAYOUTS, 'Transfer from another account'],
  inbound_transfer_reversal: [PAYOUTS, 'Transfer returned'],
  stripe_fee: [STRIPE_FEES, 'Stripe fee'],
  stripe_fee_tax: [STRIPE_FEES, 'Tax on a Stripe fee'],
};

interface Amount {
  value: number;
  currency: string;
}

interface FinancialAccount {
  id: string;
  display_name?: string | null;
  status: string;
  balance: Record<'available' | 'inbound_pending' | 'outbound_pending', Record<string, Amount>>;
}

interface TreasuryTransaction {
  id: string;
  balance_impact: { available: Amount };
  category: string;
  counterparty?: { name?: string | null } | null;
  created: string;
  description?: string | null;
  flow: { received_credit?: string | null };
  status: 'pending' | 'posted' | 'void';
  status_transitions: { posted_at?: string | null };
}

interface ReceivedCredit {
  balance_transfer?: { type: string } | null;
  bank_transfer?: {
    statement_descriptor?: string | null;
    originating_bank_account?: { aba?: { account_holder_name?: string | null } | null } | null;
  } | null;
}

/** Every account in Stripe Treasury as it is now, with the ledger account chosen for it. */
export async function listStripeAccounts(env: Env) {
  const [accounts, { results }] = await Promise.all([
    fetchAccounts(client(env)),
    env.DB.prepare('SELECT stripe_id, account FROM stripe_accounts').all<{
      stripe_id: string;
      account: string | null;
    }>(),
  ]);
  const chosen = new Map(results.map((row) => [row.stripe_id, row.account]));
  return accounts.map((account) => ({
    stripe_id: account.id,
    name: nameOf(account),
    status: account.status,
    available: decimal(held(account, 'available')),
    on_the_way_in: decimal(held(account, 'inbound_pending')),
    on_the_way_out: decimal(held(account, 'outbound_pending')),
    account: chosen.get(account.id) ?? null,
  }));
}

/** Chooses the ledger account that a Stripe account is imported into. */
export async function setStripeAccount(
  env: Env,
  who: string,
  stripeId: string,
  name: string,
): Promise<void> {
  const db = env.DB;
  if (!name.startsWith('Assets:') || IMPORTER_ACCOUNTS.has(name)) {
    throw new Error(`${name} can't be used. Open one like Assets:Bank:StripeChecking for it`);
  }
  await requireAccounts(db, [name]);
  const found = (await fetchAccounts(client(env))).find((account) => account.id === stripeId);
  if (!found) throw new Error(`There's no Stripe account ${stripeId}. Use list_stripe_accounts`);
  const before = await db
    .prepare('SELECT account FROM stripe_accounts WHERE stripe_id = ?')
    .bind(stripeId)
    .first<string>('account');
  await db.batch([
    saveAccount(db, found),
    // Reads it from the start. What's in the ledger already isn't added again.
    db
      .prepare('UPDATE stripe_accounts SET account = ?, read_to = NULL WHERE stripe_id = ?')
      .bind(name, stripeId),
    logChange(db, who, 'set_stripe_account', { stripe_id: stripeId, before, after: name }),
  ]);
}

/** The accounts to import. There are none if the business doesn't use Stripe Treasury. */
export async function findStripeAccounts(env: Env): Promise<{ id: string; name: string }[]> {
  const db = env.DB;
  let accounts: FinancialAccount[];
  try {
    accounts = await fetchAccounts(client(env));
  } catch (error) {
    // A key that was made without Treasury can't read it. That matters only once it's in use.
    if (error instanceof StripeError && error.status >= 400 && error.status < 500) {
      const used = await db.prepare('SELECT 1 FROM stripe_accounts LIMIT 1').first();
      if (!used) return [];
    }
    throw error;
  }
  if (accounts.length) await db.batch(accounts.map((account) => saveAccount(db, account)));
  return accounts.map((account) => ({ id: account.id, name: nameOf(account) }));
}

/** Imports what's new in one account, and returns how much that was. */
export async function importStripeAccount(env: Env, id: string): Promise<number> {
  const { DB: db, START_DATE: startDate, TIMEZONE: timezone } = env;
  const get = client(env);
  const saved = await db
    .prepare('SELECT name, account, read_to FROM stripe_accounts WHERE stripe_id = ?')
    .bind(id)
    .first<{ name: string; account: string | null; read_to: string | null }>();
  if (!saved) throw new Error(`There's no Stripe account ${id}`);
  const { name, account, read_to: readTo } = saved;
  if (!account) {
    const { data } = await get<{ data: unknown[] }>(`${PATH}/transactions`, {
      financial_account: id,
      'created[gte]': `${startDate}T00:00:00Z`,
      limit: 1,
    });
    if (!data.length) return 0;
    throw new Error(
      `The Stripe account "${name}" (${id}) has transactions but no ledger account. ` +
        'Choose one with set_stripe_account',
    );
  }

  const started = Date.now();
  const listed = await listV2<TreasuryTransaction>(get, `${PATH}/transactions`, {
    financial_account: id,
    'created[gte]': readTo ?? `${addDays(startDate, -EARLY_DAYS)}T00:00:00Z`,
    limit: 100,
  });
  const known = await knownImports(db, listed.map(importId));
  const fresh = listed
    .filter(
      (t) =>
        t.status === 'posted' &&
        t.balance_impact.available.value !== 0 &&
        !known.has(importId(t)) &&
        dateOf(t, timezone) >= startDate,
    )
    .sort((a, b) => postedAt(a) - postedAt(b) || a.id.localeCompare(b.id));
  const foreign = fresh.filter((t) => t.balance_impact.available.currency !== 'usd').length;
  if (foreign) throw new Error(`${foreign} transaction(s) aren't in USD`);

  const rules = await loadRules(db);
  for (const group of chunks(fresh, SAVE_EVERY)) {
    const entries = await Promise.all(
      group.map((t) => convert(get, t, rules, account, dateOf(t, timezone))),
    );
    await db.batch(insertTransactions(db, entries));
  }

  // One that's pending can post much later, so the next run starts from the oldest of those.
  const pending = listed.filter((t) => t.status === 'pending').map((t) => Date.parse(t.created));
  const next = new Date(Math.min(started - OVERLAP_MS, ...pending)).toISOString();
  const now = await get<FinancialAccount>(`${PATH}/financial_accounts/${id}`);
  const source = `stripe:${id}`;
  await db.batch([
    // Not if another ledger account was chosen meanwhile, which starts it over.
    db
      .prepare('UPDATE stripe_accounts SET read_to = ? WHERE stripe_id = ? AND account = ?')
      .bind(next, id, account),
    db.prepare('DELETE FROM reported_balances WHERE source = ?').bind(source),
    db
      .prepare(
        `INSERT INTO reported_balances (source, account, cents, pending_cents, checked_at)
         VALUES (?, ?, ?, 0, ?)`,
      )
      .bind(
        source,
        account,
        // Stripe sets money aside while it's on its way out. The ledger has it until it posts.
        held(now, 'available') + held(now, 'outbound_pending'),
        new Date().toISOString(),
      ),
  ]);
  return fresh.length;
}

async function convert(
  get: Get,
  transaction: TreasuryTransaction,
  rules: Rule[],
  account: string,
  date: string,
): Promise<NewTransaction> {
  const { category, flow } = transaction;
  const cents = transaction.balance_impact.available.value;
  let payee = tidy(transaction.counterparty?.name);
  let narration = tidy(transaction.description);
  let known = CATEGORIES[category];

  if (flow.received_credit) {
    const credit = await get<ReceivedCredit>(`${PATH}/received_credits/${flow.received_credit}`);
    const from = credit.balance_transfer?.type;
    // Only these two always come from the same business.
    if (from === 'payout') known = [PAYOUTS, 'Payout'];
    if (from === 'outbound_transfer') known = [PAYOUTS, 'Transfer from another account'];
    const bank = credit.bank_transfer;
    payee ||= tidy(bank?.originating_bank_account?.aba?.account_holder_name);
    narration ||= tidy(bank?.statement_descriptor);
  }

  const imported = {
    import_id: importId(transaction),
    date,
    cents,
    account,
    payee: payee || (known ? 'Stripe' : ''),
    narration: narration || known?.[1] || category.replaceAll('_', ' '),
  };
  if (!known) return bankTransaction(rules, imported);
  return {
    date,
    payee: imported.payee,
    narration: imported.narration,
    needs_review: false,
    review: null,
    import_id: imported.import_id,
    source_account: account,
    meta: {},
    postings: [
      { account, cents },
      { account: known[0], cents: 0 - cents },
    ],
  };
}

function client(env: Env): Get {
  if (!env.STRIPE_RESTRICTED_KEY) throw new Error("Stripe isn't set up. See docs/ledger.md");
  return stripeClient(env.STRIPE_RESTRICTED_KEY);
}

function fetchAccounts(get: Get): Promise<FinancialAccount[]> {
  return listV2<FinancialAccount>(get, `${PATH}/financial_accounts`, {
    limit: 20,
    // Stripe leaves out closed ones unless it's asked, and their last transactions still count.
    'statuses[0]': 'open',
    'statuses[1]': 'pending',
    'statuses[2]': 'closed',
  });
}

function saveAccount(db: D1Database, account: FinancialAccount): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO stripe_accounts (stripe_id, name, status) VALUES (?, ?, ?)
       ON CONFLICT (stripe_id) DO UPDATE SET name = excluded.name, status = excluded.status`,
    )
    .bind(account.id, nameOf(account), account.status);
}

function nameOf(account: FinancialAccount): string {
  return account.display_name || 'Financial account';
}

function held(account: FinancialAccount, part: keyof FinancialAccount['balance']): number {
  return account.balance[part].usd?.value ?? 0;
}

function importId(transaction: TreasuryTransaction): string {
  // Not `stripe:`, which the import of the Stripe balance uses to see how far it got.
  return `stripe_treasury:${transaction.id}`;
}

function postedAt(transaction: TreasuryTransaction): number {
  return Date.parse(transaction.status_transitions.posted_at ?? transaction.created);
}

function dateOf(transaction: TreasuryTransaction, timezone: string): string {
  return localDate(new Date(postedAt(transaction)), timezone);
}

function tidy(text: string | null | undefined): string {
  return (text ?? '').split(/\s+/).filter(Boolean).join(' ');
}
