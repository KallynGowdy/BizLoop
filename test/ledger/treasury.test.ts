import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, test } from 'vitest';
import { runImport } from '../../src/ledger/import.ts';
import { checkBalances } from '../../src/ledger/plaid.ts';
import { amounts, callTool, ledger, only } from '../helpers.ts';
import { FakeStripe } from './fake-stripe.ts';

const MAIN = 'Assets:Bank:StripeChecking';
const TAXES = 'Assets:Bank:StripeTaxes';
const CLEARING = 'Assets:Clearing:StripePayouts';

const reader = { email: 'reader@example.com' };

let stripe: FakeStripe;

beforeEach(async () => {
  stripe = new FakeStripe();
  stripe.account('fa_main', 'Main');
  await callTool('open_account', { account: MAIN, tax_category: null });
  await callTool('open_account', { account: TAXES, tax_category: null });
});

const choose = (stripe_id = 'fa_main', account = MAIN) =>
  callTool('set_stripe_account', { stripe_id, account });

async function run() {
  const results = await runImport(env);
  const failed = results.find((result) => result.error);
  if (failed) throw new Error(failed.error);
  return results;
}

async function balanceOf(name: string): Promise<string> {
  const accounts = JSON.parse(await callTool('list_accounts'));
  return accounts.find((account: { name: string }) => account.name === name).balance;
}

it('lists the accounts with what they hold, and changes nothing', async () => {
  stripe.account('fa_other');
  stripe.move('fa_main', 'received_credit', 1250);
  await choose();
  const listed = JSON.parse(await callTool('list_stripe_accounts', {}, reader));
  expect(listed).toEqual([
    {
      stripe_id: 'fa_main',
      name: 'Main',
      status: 'open',
      available: '12.50',
      on_the_way_in: '0.00',
      on_the_way_out: '0.00',
      account: MAIN,
    },
    expect.objectContaining({ stripe_id: 'fa_other', name: 'Financial account', account: null }),
  ]);
  expect(JSON.parse(await callTool('ledger_status')).sources.stripe_accounts).toHaveLength(1);
});

it('matches a payout with its arrival', async () => {
  await choose();
  stripe.add('payout', -5000);
  stripe.move('fa_main', 'received_credit', 5000, {
    credit: { balance_transfer: { type: 'payout' } },
  });
  await run();
  const arrived = (await ledger()).find((entry) => entry.source_account === MAIN);
  expect(arrived && amounts(arrived)).toEqual([`${MAIN} 50.00`, `${CLEARING} -50.00`]);
  expect(arrived).toMatchObject({
    payee: 'Stripe',
    narration: 'Payout',
    needs_review: false,
    import_id: 'stripe_treasury:trxn_1',
  });
  expect(await balanceOf(CLEARING)).toBe('0.00');
});

it('matches both sides of a transfer between two accounts', async () => {
  stripe.account('fa_taxes', 'Taxes');
  await choose();
  await choose('fa_taxes', TAXES);
  stripe.move('fa_main', 'outbound_transfer', -2000);
  stripe.move('fa_taxes', 'received_credit', 2000, {
    credit: { balance_transfer: { type: 'outbound_transfer' } },
  });
  await run();
  expect(await ledger()).toHaveLength(2);
  expect(await balanceOf(MAIN)).toBe('-20.00');
  expect(await balanceOf(TAXES)).toBe('20.00');
  expect(await balanceOf(CLEARING)).toBe('0.00');
});

test.each([
  ['outbound_transfer_reversal', 700, `${CLEARING} -7.00`],
  ['inbound_transfer', 700, `${CLEARING} -7.00`],
  ['stripe_fee', -30, 'Expenses:StripeFees 0.30'],
])('books %s', async (category, cents, other) => {
  await choose();
  stripe.move('fa_main', category, cents);
  await run();
  const entry = await only();
  expect(amounts(entry)[1]).toBe(other);
  expect(entry.needs_review).toBe(false);
});

it('uses the rules for money from or to anyone else', async () => {
  await choose();
  stripe.move('fa_main', 'outbound_payment', -900, { from: 'Google  Ads' });
  stripe.move('fa_main', 'received_debit', -100, { from: 'Acme', date: '2026-12-11' });
  stripe.move('fa_main', 'received_credit', 300, {
    date: '2026-12-12',
    credit: {
      bank_transfer: {
        statement_descriptor: 'INVOICE 7',
        originating_bank_account: { aba: { account_holder_name: 'Example Co' } },
      },
    },
  });
  // Someone else's Stripe account can send money too, and that isn't a transfer.
  stripe.move('fa_main', 'received_credit', 400, {
    date: '2026-12-13',
    credit: { balance_transfer: { type: 'outbound_payment' } },
  });
  await run();
  const entries = await ledger();
  expect(entries.map((entry) => [entry.payee, entry.narration, amounts(entry)[1]])).toEqual([
    ['Google Ads', 'outbound payment', 'Expenses:Advertising 9.00'],
    ['Acme', 'received debit', 'Expenses:Uncategorized 1.00'],
    ['Example Co', 'INVOICE 7', 'Income:Uncategorized -3.00'],
    ['', 'received credit', 'Income:Uncategorized -4.00'],
  ]);
  expect(entries.map((entry) => entry.needs_review)).toEqual([false, true, true, true]);
});

it('waits for a transaction to post, however long that takes', async () => {
  await choose();
  const slow = stripe.move('fa_main', 'outbound_payment', -500, {
    date: '2026-02-01',
    posted: '2026-03-20',
    status: 'pending',
  });
  stripe.move('fa_main', 'outbound_payment', -100, { date: '2026-02-02', status: 'void' });
  await run();
  expect(await ledger()).toEqual([]);
  slow.status = 'posted';
  await run();
  expect((await only()).date).toBe('2026-03-20');
  await run();
  await only();
});

it('reads every page, adds nothing twice, and starts at the start date', async () => {
  stripe.pageSize = 2;
  await choose();
  stripe.move('fa_main', 'stripe_fee', -1, { date: '2025-12-20' });
  stripe.move('fa_main', 'stripe_fee', -1, { date: '2025-12-20', posted: '2026-01-02' });
  for (let i = 0; i < 24; i++) stripe.move('fa_main', 'stripe_fee', -1);
  await run();
  await run();
  expect(await ledger()).toHaveLength(25);
  // Choosing again reads everything again.
  await choose();
  await run();
  expect(await ledger()).toHaveLength(25);
});

it('compares the ledger with what the account holds, before money on its way out has left', async () => {
  await choose();
  stripe.move('fa_main', 'stripe_fee', 1000);
  const account = stripe.accounts.get('fa_main');
  if (account) account.out = 400;
  await run();
  const checks = await checkBalances(env.DB);
  expect(checks.find((check) => check.account === MAIN)).toMatchObject({
    reported: '10.00',
    matches: true,
  });
});

describe('an account with no ledger account', () => {
  it('is reported once money moves through it, and the others still import', async () => {
    stripe.account('fa_taxes', 'Taxes');
    // Nothing has happened in either, so there's nothing to say.
    await run();
    await choose('fa_taxes', TAXES);
    stripe.move('fa_main', 'stripe_fee', -1);
    stripe.move('fa_taxes', 'stripe_fee', -2);
    const results = await runImport(env);
    expect(results.find((result) => result.source === 'stripe:Main')?.error).toContain(
      'Choose one with set_stripe_account',
    );
    expect((await only()).source_account).toBe(TAXES);
  });

  it('can be given only an open asset account , not one that imports depend on', async () => {
    await expect(choose('fa_main', 'Assets:Stripe')).rejects.toThrow("can't be used");
    await expect(choose('fa_main', 'Expenses:Hosting')).rejects.toThrow("can't be used");
    await expect(choose('fa_main', 'Assets:Bank:Nothing')).rejects.toThrow('Not an account');
    await expect(choose('fa_missing')).rejects.toThrow("There's no Stripe account");
  });
});

it('is left out if the key cannot read it, until it is in use', async () => {
  stripe.treasuryError = 403;
  expect((await run()).map((result) => result.source)).toEqual(['stripe', 'exports']);
  await expect(callTool('list_stripe_accounts')).rejects.toThrow(
    'Stripe refused to read financial_accounts: The key needs another permission',
  );
  stripe.treasuryError = null;
  await choose();
  stripe.treasuryError = 403;
  await expect(run()).rejects.toThrow('another permission');
});

it('imports nothing from an account with a transaction that is not in USD', async () => {
  await choose();
  stripe.move('fa_main', 'stripe_fee', -1);
  stripe.move('fa_main', 'stripe_fee', -1, { currency: 'eur' });
  await expect(run()).rejects.toThrow("1 transaction(s) aren't in USD");
  expect(await ledger()).toEqual([]);
});

it('keeps its ledger account when that is renamed, and stops it from being closed', async () => {
  await choose();
  await expect(callTool('close_account', { account: MAIN })).rejects.toThrow('imported into it');
  await callTool('rename_account', { account: MAIN, new_name: 'Assets:Bank:Main' });
  stripe.move('fa_main', 'stripe_fee', -1);
  await run();
  expect((await only()).source_account).toBe('Assets:Bank:Main');
});
