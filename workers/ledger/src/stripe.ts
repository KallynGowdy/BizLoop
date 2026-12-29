/**
 * Turns Stripe balance transactions into ledger transactions.
 *
 * Balance transactions cover everything that changes the Stripe balance. Each one
 * becomes one transaction that changes `Assets:Stripe` by exactly its `net`. This only
 * reads from Stripe.
 */
import { fetchWithRetry } from '@bizloop/mcp-kit';
import {
  insertTransactions,
  knownImports,
  type NewTransaction,
  PAYOUTS,
  type Posting,
  REFUNDS,
  SALES_TAX,
  STRIPE,
  STRIPE_FEES,
  SUSPENSE,
  UNCATEGORIZED_INCOME,
} from './books.ts';
import type { Env } from './env.ts';
import { addDays, chunks, daysBetween, localDate, sum } from './values.ts';

// The objects between a charge and its invoice change between API versions, so check
// `findPurchase` against Stripe's docs before changing this.
const API_VERSION = '2026-12-16.endive';

// How far before the newest import each run looks again, in case one showed up late.
const OVERLAP_DAYS = 7;

/** How many are saved at a time, oldest first, so a run that's cut short can go on. */
const SAVE_EVERY = 10;

/** `reporting_category` -> the other side, and a description. Charges are separate. */
const CATEGORIES: Record<string, [string, string]> = {
  refund: [REFUNDS, 'Refund'],
  refund_failure: [REFUNDS, 'Failed refund'],
  dispute: [REFUNDS, 'Dispute'],
  dispute_reversal: [REFUNDS, 'Dispute reversed'],
  fee: [STRIPE_FEES, 'Stripe fee'],
  payout: [PAYOUTS, 'Payout'],
  payout_reversal: [PAYOUTS, 'Payout returned'],
};

interface BalanceTransaction {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  created: number;
  reporting_category: string;
  source: string | null;
}

/** One thing the customer bought, in cents. */
interface Line {
  product: string | null;
  /** After discounts, without tax. Negative for a proration credit. */
  cents: number;
  tax: number;
  start?: string;
  end?: string;
}

interface Purchase {
  lines: Line[];
  /** How much of the customer's balance was used, such as a referral reward. */
  credit: number;
}

interface InvoiceItem {
  amount: number;
  discount_amounts: { amount: number }[] | null;
  taxes: { amount: number; tax_behavior: string }[] | null;
  pricing: { price_details?: { product: string } | null } | null;
  period: { start: number; end: number };
}

interface CheckoutItem {
  amount_total: number;
  amount_tax: number;
  price: { product: string } | null;
}

type Get = <T>(path: string, parameters?: Record<string, string | number>) => Promise<T>;

export async function importStripe(env: Env, key: string): Promise<number> {
  const get = client(key);
  const { DB: db, TIMEZONE: timezone, START_DATE: startDate } = env;
  const newest = await db
    .prepare(`SELECT MAX(date) AS date FROM transactions WHERE import_id LIKE 'stripe:%'`)
    .first<string>('date');
  const again = addDays(newest ?? startDate, -OVERLAP_DAYS);
  const since = again < startDate ? startDate : again;

  const listed = await list<BalanceTransaction>(get, 'balance_transactions', {
    // A day early, because the date is in your time zone and not UTC.
    'created[gte]': Date.parse(addDays(since, -1)) / 1000,
  });
  const known = await knownImports(
    db,
    listed.map((t) => importId(t)),
  );
  const fresh = listed
    .filter((t) => !known.has(importId(t)) && date(t.created, timezone) >= startDate)
    .sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  const foreign = fresh.filter((t) => t.currency !== 'usd').length;
  if (foreign) throw new Error(`${foreign} Stripe transaction(s) aren't in USD`);

  const { results } = await db
    .prepare('SELECT product_id, account FROM stripe_products')
    .all<{ product_id: string; account: string }>();
  const products = new Map(results.map((row) => [row.product_id, row.account]));
  for (const group of chunks(fresh, SAVE_EVERY)) {
    const entries = await Promise.all(group.map((t) => convert(get, t, products, timezone)));
    const strange = entries.filter((entry) => entry.postings.at(-1)?.account === SUSPENSE);
    await db.batch([
      ...insertTransactions(db, entries),
      ...strange.map((entry) =>
        db
          .prepare('INSERT INTO attention (message, created_at) VALUES (?, ?)')
          .bind(
            `${entry.date}: ${entry.import_id} has a category this doesn't know, so it's in ` +
              `${SUSPENSE}. Move it to the right account.`,
            new Date().toISOString(),
          ),
      ),
    ]);
  }

  const balance =
    await get<Record<'available' | 'pending', { amount: number; currency: string }[]>>('balance');
  const parts = [...balance.available, ...balance.pending].filter((p) => p.currency === 'usd');
  await db
    .prepare(
      `INSERT OR REPLACE INTO reported_balances (source, account, cents, pending_cents, checked_at)
       VALUES ('stripe', ?, ?, 0, ?)`,
    )
    .bind(STRIPE, sum(parts.map((p) => p.amount)), new Date().toISOString())
    .run();
  return fresh.length;
}

function client(key: string): Get {
  return async (path, parameters = {}) => {
    const url = new URL(`https://api.stripe.com/v1/${path}`);
    for (const [name, value] of Object.entries(parameters)) {
      url.searchParams.set(name, String(value));
    }
    const response = await fetchWithRetry(url.href, {
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': API_VERSION },
    });
    const body = await response.json<{ error?: { code?: string; message?: string } }>();
    if (!response.ok) {
      const reason = body.error?.message ?? body.error?.code ?? response.status;
      throw new Error(`Stripe refused to read ${path.split('/')[0]}: ${reason}`);
    }
    return body as never;
  };
}

async function list<T extends { id?: string }>(
  get: Get,
  path: string,
  parameters: Record<string, string | number> = {},
): Promise<T[]> {
  const items: T[] = [];
  for (;;) {
    const last = items.at(-1)?.id;
    const page = await get<{ data: T[]; has_more: boolean }>(path, {
      ...parameters,
      limit: 100,
      ...(last ? { starting_after: last } : {}),
    });
    items.push(...page.data);
    if (!page.has_more || !page.data.length) return items;
  }
}

function importId(transaction: BalanceTransaction): string {
  return `stripe:${transaction.id}`;
}

function date(timestamp: number, timezone: string): string {
  return localDate(new Date(timestamp * 1000), timezone);
}

async function convert(
  get: Get,
  transaction: BalanceTransaction,
  products: Map<string, string>,
  timezone: string,
): Promise<NewTransaction> {
  const { amount, source, reporting_category: category } = transaction;
  if (category === 'charge' && source) {
    return entry(transaction, timezone, await describeCharge(get, transaction, products, timezone));
  }
  const [account, narration] = CATEGORIES[category] ?? [SUSPENSE, `Unrecognized: ${category}`];
  return entry(transaction, timezone, {
    narration,
    postings: [{ account, cents: 0 - amount }],
    meta: source ? { source } : {},
    review: account === SUSPENSE ? 'Unknown category' : null,
  });
}

function entry(
  transaction: BalanceTransaction,
  timezone: string,
  details: Pick<NewTransaction, 'narration' | 'postings' | 'meta' | 'review'>,
): NewTransaction {
  // `net` is always `amount` minus `fee`, and `postings` add up to `-amount`, so this
  // balances whatever the category.
  const { net, fee } = transaction;
  return {
    ...details,
    date: date(transaction.created, timezone),
    payee: 'Stripe',
    needs_review: details.review !== null,
    import_id: importId(transaction),
    source_account: STRIPE,
    postings: [
      { account: STRIPE, cents: net },
      ...(fee ? [{ account: STRIPE_FEES, cents: fee }] : []),
      ...details.postings,
    ],
  };
}

async function describeCharge(
  get: Get,
  transaction: BalanceTransaction,
  products: Map<string, string>,
  timezone: string,
): Promise<Pick<NewTransaction, 'narration' | 'postings' | 'meta' | 'review'>> {
  const charge = await get<{ id: string; currency: string; payment_intent: string | null }>(
    `charges/${transaction.source}`,
  );
  const meta: Record<string, string> = { charge: charge.id };
  const received = transaction.amount;
  const purchase = await findPurchase(get, charge.payment_intent, timezone);
  const [first, ...rest] = purchase.lines;
  if (!first) {
    return {
      narration: 'Charge',
      postings: [{ account: UNCATEGORIZED_INCOME, cents: -received }],
      meta,
      review: "Couldn't find what was bought",
    };
  }

  const main = rest.reduce((most, line) => (line.cents > most.cents ? line : most), first);
  let lines = purchase.lines.filter((line) => line.cents);
  let tax = sum(purchase.lines.map((line) => line.tax));
  const total = sum(lines.map((line) => line.cents)) + tax;
  const reviews = new Set<string>();
  if (charge.currency !== 'usd') {
    // The lines are in the customer's currency, so they can't be split.
    lines = [{ ...main, cents: received }];
    tax = 0;
    reviews.add('Paid in another currency');
  } else if (total !== received) {
    tax = Math.min(tax, received);
    lines = [{ ...main, cents: received - tax }];
    if (purchase.credit > 0 && total - purchase.credit === received) meta.customer_credit = 'true';
    else reviews.add("The invoice doesn't add up to the charge");
  }

  const postings: Posting[] = lines.map((line) => {
    const account = products.get(line.product ?? '');
    if (!account) reviews.add(`Unknown product ${line.product ?? ''}`.trim());
    return {
      account: account ?? UNCATEGORIZED_INCOME,
      cents: 0 - line.cents,
      service_start: line.start ?? null,
      service_end: line.end ?? null,
    };
  });
  if (tax) postings.push({ account: SALES_TAX, cents: -tax });
  const changed = purchase.lines.some((line) => line.cents < 0);
  return {
    narration: describe(main, products) + (changed ? ', plan change' : ''),
    postings,
    meta,
    review: reviews.size ? [...reviews].join('; ') : null,
  };
}

/** What a charge paid for: an invoice, or a one-time Checkout Session. */
async function findPurchase(
  get: Get,
  paymentIntent: string | null,
  timezone: string,
): Promise<Purchase> {
  if (!paymentIntent) return { lines: [], credit: 0 };
  const payments = await list<{ id: string; invoice: string }>(get, 'invoice_payments', {
    'payment[type]': 'payment_intent',
    'payment[payment_intent]': paymentIntent,
  });
  const invoices = [...new Set(payments.map((payment) => payment.invoice))];
  if (!invoices.length) return { lines: await checkoutLines(get, paymentIntent), credit: 0 };

  const purchase: Purchase = { lines: [], credit: 0 };
  for (const id of invoices) {
    const invoice = await get<{ starting_balance: number; ending_balance: number | null }>(
      `invoices/${id}`,
    );
    // A customer's credit is a negative balance, so using it raises it.
    purchase.credit += (invoice.ending_balance ?? 0) - invoice.starting_balance;
    const items = await list<InvoiceItem & { id: string }>(get, `invoices/${id}/lines`);
    purchase.lines.push(...items.map((item) => invoiceLine(item, timezone)));
  }
  return purchase;
}

function invoiceLine(item: InvoiceItem, timezone: string): Line {
  const taxes = item.taxes ?? [];
  const included = taxes.filter((tax) => tax.tax_behavior === 'inclusive');
  const start = date(item.period.start, timezone);
  const end = date(item.period.end, timezone);
  return {
    product: item.pricing?.price_details?.product ?? null,
    cents:
      item.amount -
      sum((item.discount_amounts ?? []).map((discount) => discount.amount)) -
      sum(included.map((tax) => tax.amount)),
    tax: sum(taxes.map((tax) => tax.amount)),
    ...(start < end ? { start, end } : {}),
  };
}

async function checkoutLines(get: Get, paymentIntent: string): Promise<Line[]> {
  const sessions = await get<{ data: { id: string }[] }>('checkout/sessions', {
    payment_intent: paymentIntent,
    limit: 1,
  });
  const session = sessions.data[0];
  if (!session) return [];
  const items = await list<CheckoutItem & { id: string }>(
    get,
    `checkout/sessions/${session.id}/line_items`,
  );
  return items.map((item) => ({
    product: item.price?.product ?? null,
    // `amount_total` is after discounts and includes tax.
    cents: item.amount_total - item.amount_tax,
    tax: item.amount_tax,
  }));
}

function describe(line: Line, products: Map<string, string>): string {
  const name =
    products
      .get(line.product ?? '')
      ?.split(':')
      .at(-1) ?? 'Unknown product';
  const days = line.start && line.end ? daysBetween(line.start, line.end) : 0;
  if (days === 365 || days === 366) return `${name}, yearly`;
  if (days >= 28 && days <= 31) return `${name}, monthly`;
  return name;
}
