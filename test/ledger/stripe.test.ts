import { env } from 'cloudflare:workers';
import { beforeEach, expect, it, test } from 'vitest';
import type { Transaction } from '../../src/ledger/books.ts';
import { runImport } from '../../src/ledger/import.ts';
import { checkBalances } from '../../src/ledger/plaid.ts';
import { amounts, callTool, ledger, only } from '../helpers.ts';
import { FakeStripe, line, ONCE, PRO, TEAM } from './fake-stripe.ts';

let stripe: FakeStripe;

beforeEach(async () => {
  stripe = new FakeStripe();
  for (const [product_id, account] of [
    [PRO, 'Income:Pro'],
    [TEAM, 'Income:Team'],
    [ONCE, 'Income:Once'],
  ]) {
    await callTool('open_account', { account, tax_category: null });
    await callTool('set_stripe_product', { product_id, account });
  }
});

async function run() {
  const [result] = await runImport(env);
  if (result?.error) throw new Error(result.error);
}

it('books a yearly charge with its fee and the time it covers', async () => {
  stripe.invoice(6000, [line(PRO, 6000)], { fee: 204 });
  await run();
  const entry = await only();
  expect(amounts(entry)).toEqual([
    'Assets:Stripe 57.96',
    'Expenses:StripeFees 2.04',
    'Income:Pro -60.00',
  ]);
  expect(entry).toMatchObject({
    date: '2026-12-10',
    payee: 'Stripe',
    narration: 'Pro, yearly',
    needs_review: false,
    import_id: 'stripe:txn_1',
    meta: { charge: 'ch_1' },
  });
  expect(entry.postings[2]).toMatchObject({
    service_start: '2026-12-10',
    service_end: '2027-12-10',
  });
});

it('uses your time zone for dates', async () => {
  // 11pm in New York is already the next day in UTC.
  stripe.add('payout', -100, { date: '2026-12-11', hour: 4 });
  await run();
  expect((await only()).date).toBe('2026-12-10');
});

it('finds a one-time purchase in its Checkout Session', async () => {
  stripe.checkout(8640, ONCE, 640);
  await run();
  const entry = await only();
  expect(amounts(entry).slice(1)).toEqual(['Income:Once -80.00', 'Liabilities:SalesTax -6.40']);
  expect(entry.narration).toBe('Once');
});

it('splits a plan change by line', async () => {
  const part = { start: '2026-12-10', end: '2026-12-20' };
  stripe.invoice(1900, [
    line(PRO, -300, part),
    line(TEAM, 700, part),
    line(TEAM, 1500, { start: '2026-12-20', end: '2027-01-20' }),
  ]);
  await run();
  const entry = await only();
  expect(amounts(entry).slice(1)).toEqual([
    'Income:Pro 3.00',
    'Income:Team -7.00',
    'Income:Team -15.00',
  ]);
  expect(entry).toMatchObject({ narration: 'Team, monthly, plan change', needs_review: false });
});

it('takes off discounts', async () => {
  stripe.invoice(4500, [line(PRO, 6000, { discount: 1500 })]);
  await run();
  expect(amounts(await only())[1]).toBe('Income:Pro -45.00');
});

it('books only what was charged when customer credit pays the rest', async () => {
  stripe.invoice(4000, [line(PRO, 1000), line(TEAM, 5000)], { before: -2500, after: -500 });
  await run();
  const entry = await only();
  expect(amounts(entry).slice(1)).toEqual(['Income:Team -40.00']);
  expect(entry).toMatchObject({ needs_review: false, meta: { customer_credit: 'true' } });
});

test.each([4000, 7000])('an unexplained difference needs review: %d', async (charged) => {
  stripe.invoice(charged, [line(PRO, 6000)]);
  await run();
  const entry = await only();
  expect(amounts(entry)[1]).toBe(`Income:Pro -${charged / 100}.00`);
  expect(entry.review).toBe("The invoice doesn't add up to the charge");
  expect(entry.needs_review).toBe(true);
});

test.each([
  { charged: 6480, inclusive: false, income: '-60.00' },
  { charged: 6000, inclusive: true, income: '-55.20' },
])('sales tax, inclusive: $inclusive', async ({ charged, inclusive, income }) => {
  stripe.invoice(charged, [line(PRO, 6000, { tax: 480, inclusive })]);
  await run();
  expect(amounts(await only()).slice(1)).toEqual([
    `Income:Pro ${income}`,
    'Liabilities:SalesTax -4.80',
  ]);
});

it('flags another currency, an unknown product and a charge with no purchase', async () => {
  stripe.invoice(6100, [line(PRO, 5500)], { paidIn: 'eur' });
  stripe.invoice(6000, [line('prod_other', 6000)]);
  stripe.charge(500);
  await run();
  const bySize = (entry: Transaction) => entry.postings[0]?.cents ?? 0;
  const entries = (await ledger()).sort((a, b) => bySize(a) - bySize(b));
  expect(entries.map((entry) => amounts(entry)[1])).toEqual([
    'Income:Uncategorized -5.00',
    'Income:Uncategorized -60.00',
    'Income:Pro -61.00',
  ]);
  expect(entries.every((entry) => entry.needs_review)).toBe(true);
  expect(entries[1]?.review).toBe('Unknown product prod_other');
});

test.each([
  ['refund', -6000, 0, 'Income:Refunds 60.00'],
  ['dispute', -6000, 1500, 'Income:Refunds 60.00'],
  ['dispute_reversal', 6000, -1500, 'Income:Refunds -60.00'],
  ['fee', -150, 0, 'Expenses:StripeFees 1.50'],
  ['payout', -5000, 0, 'Assets:Clearing:StripePayouts 50.00'],
  ['payout_reversal', 5000, 0, 'Assets:Clearing:StripePayouts -50.00'],
])('books a %s', async (category, amount, fee, other) => {
  stripe.add(category, amount, { fee });
  await run();
  const entry = await only();
  expect(entry.postings[0]?.cents).toBe(amount - fee);
  expect(amounts(entry).at(-1)).toBe(other);
  expect(entry.needs_review).toBe(false);
});

it('puts a category it does not know in suspense, and says so', async () => {
  stripe.add('mystery', 700);
  await run();
  expect(amounts(await only())[1]).toBe('Assets:Suspense -7.00');
  const { attention } = JSON.parse(await callTool('ledger_status'));
  expect(attention).toHaveLength(1);
  expect(attention[0].message).toContain('stripe:txn_1');
});

it('reads every page, and adds nothing twice', async () => {
  stripe.pageSize = 2;
  for (let i = 0; i < 25; i++) stripe.add('payout', -100);
  stripe.invoice(500, Array(5).fill(line(PRO, 100)));
  await run();
  await run();
  expect(await ledger()).toHaveLength(26);
});

it('skips what came before the start date', async () => {
  stripe.add('payout', -100, { date: '2025-12-31' });
  stripe.add('payout', -100, { date: '2026-01-01' });
  await run();
  expect((await only()).date).toBe('2026-01-01');
});

it('imports nothing if a transaction is not in USD', async () => {
  stripe.add('payout', -100);
  stripe.add('payout', -100, { currency: 'eur' });
  await expect(run()).rejects.toThrow("1 Stripe transaction(s) aren't in USD");
  expect(await ledger()).toEqual([]);
});

it('compares the ledger with the balance Stripe reports', async () => {
  stripe.add('payout', -100);
  await run();
  expect(await checkBalances(env.DB)).toMatchObject([{ matches: true, difference: null }]);
  stripe.balance = 400;
  await run();
  expect(await checkBalances(env.DB)).toMatchObject([{ matches: false, difference: '-5.00' }]);
});

it('files new sales by the account of their product, and can say what was changed', async () => {
  await callTool('set_stripe_product', { product_id: ONCE, account: 'Income:Pro' });
  stripe.invoice(6000, [line(ONCE, 6000)]);
  await run();
  expect(amounts(await only())[1]).toBe('Income:Pro -60.00');
  await expect(
    callTool('set_stripe_product', { product_id: ONCE, account: 'Income:Nothing' }),
  ).rejects.toThrow('Not an account');
});

it('can give a sale of an unknown product an account afterwards', async () => {
  stripe.invoice(6000, [line('prod_other', 6000)], { fee: 204 });
  await run();
  const { id } = await only();
  await callTool('categorize_transactions', { items: [{ id, account: 'Income:Pro' }] });
  const entry = await only();
  expect(amounts(entry)).toEqual([
    'Assets:Stripe 57.96',
    'Expenses:StripeFees 2.04',
    'Income:Pro -60.00',
  ]);
  // It still covers the same time, which the monthly report needs.
  expect(entry.postings[2]).toMatchObject({ service_start: '2026-12-10' });
  // The next import doesn't bring it back.
  await run();
  expect(await only()).toEqual(entry);
});
