import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { insertTransactions, type NewTransaction } from '../src/books.ts';
import { backUp } from '../src/import.ts';
import { bankTransaction } from '../src/rules.ts';
import { decimal, isDate, localDate, money, parseCents } from '../src/values.ts';
import { amounts, callTool, context, ledger, only, send } from './helpers.ts';

const CHECKING = 'Assets:Bank:Checking';

async function add(date: string, account: string, amount: string, other = CHECKING) {
  const opposite = amount.startsWith('-') ? amount.slice(1) : `-${amount}`;
  const postings = [
    { account, amount },
    { account: other, amount: opposite },
  ];
  return JSON.parse(
    await callTool('add_transaction', { date, payee: 'Acme', description: 'Thing', postings }),
  );
}

async function imported(cents = -1234, extra: Partial<NewTransaction> = {}) {
  const transaction = bankTransaction([], {
    import_id: `plaid:${crypto.randomUUID()}`,
    date: '2026-12-10',
    cents,
    payee: 'Acme "Inc" \\',
    narration: 'Thing',
    account: CHECKING,
  });
  await env.DB.batch(insertTransactions(env.DB, [{ ...transaction, ...extra }]));
  return only();
}

const changes = async () =>
  (await env.DB.prepare('SELECT who, action, details FROM changes ORDER BY id').all()).results;

describe('access', () => {
  it('refuses everything when Access is not in front', async () => {
    for (const path of ['/mcp', '/import', '/ledger.beancount', '/']) {
      expect((await send(path, {}, context(null))).status).toBe(403);
    }
  });

  it('refuses requests from other sites, which could carry an Access cookie', async () => {
    const headers = { Origin: 'https://evil.example' };
    expect((await send('/mcp', { method: 'POST', headers })).status).toBe(403);
    expect((await send('/import', { method: 'POST', headers })).status).toBe(403);
  });
});

describe('values', () => {
  it('reads and writes money exactly', () => {
    expect(['12.34', '-0.05', '+7', '1.5'].map(parseCents)).toEqual([1234, -5, 700, 150]);
    for (const bad of ['', '1.234', '1,000', 'abc', '1e3', '.5', '99999999999999999']) {
      expect(() => parseCents(bad)).toThrow();
    }
    expect([0, 5, -5, 123456].map(decimal)).toEqual(['0.00', '0.05', '-0.05', '1234.56']);
    expect([-0, -123456].map(money)).toEqual(['$0.00', '-$1,234.56']);
  });

  it('knows which dates exist', () => {
    expect(isDate('2028-02-29')).toBe(true);
    expect(isDate('2026-02-29')).toBe(false);
    expect(localDate(new Date('2026-12-11T04:59:00Z'), 'America/New_York')).toBe('2026-12-10');
  });
});

describe('editing', () => {
  it('adds a transaction, and records who did', async () => {
    await add('2026-08-31', 'Expenses:Hosting', '2.36', 'Equity:OwnerContributions');
    expect(amounts(await only())).toEqual([
      'Expenses:Hosting 2.36',
      'Equity:OwnerContributions -2.36',
    ]);
    expect(await changes()).toMatchObject([
      { who: 'owner@example.com', action: 'add_transaction' },
    ]);
  });

  it('refuses one that does not balance or uses an unknown account', async () => {
    const send = (amount: string, account: string) =>
      callTool('add_transaction', {
        date: '2026-08-31',
        payee: '',
        description: '',
        postings: [
          { account, amount: '1.00' },
          { account: CHECKING, amount },
        ],
      });
    await expect(send('-0.99', 'Expenses:Hosting')).rejects.toThrow('must add up to 0');
    await expect(send('-1.00', 'Expenses:Typo')).rejects.toThrow('Not an account: Expenses:Typo');
    expect(await ledger()).toEqual([]);
  });

  it('categorizes imported transactions, all or none', async () => {
    const { id } = await imported();
    const item = { id, account: 'Expenses:Software' };
    await expect(
      callTool('categorize_transactions', { items: [item, { ...item, id: 'nope' }] }),
    ).rejects.toThrow('no transaction nope');
    expect((await only()).needs_review).toBe(true);
    await callTool('categorize_transactions', { items: [item] });
    const entry = await only();
    expect(amounts(entry)).toEqual([`${CHECKING} -12.34`, 'Expenses:Software 12.34']);
    expect(entry.needs_review).toBe(false);
  });

  it('splits an imported transaction, but keeps what the bank said', async () => {
    const { id, import_id } = await imported();
    const split = (bank: string) =>
      callTool('update_transaction', {
        id,
        needs_review: false,
        postings: [
          { account: CHECKING, amount: bank },
          { account: 'Expenses:Software', amount: '10.00' },
          { account: 'Equity:OwnerDraws', amount: decimal(-1000 - parseCents(bank)) },
        ],
      });
    await expect(split('-12.00')).rejects.toThrow("its amount there can't change");
    await split('-12.34');
    const entry = await only();
    expect(entry).toMatchObject({ id, import_id, needs_review: false, payee: 'Acme "Inc" \\' });
    expect(entry.postings).toHaveLength(3);
  });

  it('deletes only what was added by hand', async () => {
    const { id } = await imported();
    await expect(callTool('delete_transaction', { id })).rejects.toThrow("can't be deleted");
    const manual = await add('2026-08-31', 'Expenses:Hosting', '1.00');
    await callTool('delete_transaction', { id: manual.id });
    expect(await ledger()).toHaveLength(1);
  });

  it('puts a rule first or last', async () => {
    await callTool('add_rule', { match: 'last', account: 'Expenses:Hosting' });
    const rules = JSON.parse(
      await callTool('add_rule', { match: 'first', account: 'Expenses:Hosting', first: true }),
    );
    const names = rules.map((rule: { match: string }) => rule.match);
    expect(names).toEqual(['first', 'google.*ads', 'stripe', 'last']);
    await expect(
      callTool('add_rule', { match: '(oops', account: 'Expenses:Hosting' }),
    ).rejects.toThrow('valid regular expression');
  });
});

it('finds transactions by account, text and review', async () => {
  await add('2026-08-31', 'Expenses:Hosting', '1.00');
  await add('2026-09-01', 'Expenses:Software', '2.00');
  await imported().catch(() => {}); // `only` fails, but it's saved
  const find = async (filter: object) =>
    JSON.parse(await callTool('list_transactions', { ...filter })).transactions.length;
  expect(await find({})).toBe(3);
  expect(await find({ account: 'Expenses' })).toBe(3);
  expect(await find({ account: 'Expenses:Hosting' })).toBe(1);
  expect(await find({ account: 'Expenses:Host' })).toBe(0);
  expect(await find({ from: '2026-09-01', to: '2026-09-30' })).toBe(1);
  expect(await find({ needs_review: true })).toBe(1);
  expect(await find({ text: 'INC' })).toBe(1);
  expect(JSON.parse(await callTool('list_transactions', { limit: 1 })).more).toBe(true);
});

describe('reports', () => {
  it('shows profit, what the business is worth, and undelivered sales', async () => {
    await add('2026-07-15', 'Income:Sales', '-50.00');
    await add('2026-08-01', 'Expenses:Hosting', '20.00');
    await add('2026-08-02', CHECKING, '100.00', 'Equity:OwnerContributions');
    const sale = bankTransaction([], {
      import_id: 'stripe:1',
      date: '2026-08-31',
      cents: 36500,
      payee: 'Stripe',
      narration: 'Yearly',
      account: 'Assets:Stripe',
    });
    sale.postings[1] = {
      account: 'Income:Sales',
      cents: -36500,
      service_start: '2026-08-31',
      service_end: '2027-08-31',
    };
    await env.DB.batch(insertTransactions(env.DB, [sale]));
    const report = await callTool('monthly_report', { month: '2026-08' });
    expect(report).toContain('| Sales | $365.00 | $50.00 | $415.00 |');
    expect(report).toContain('| **Profit** | **$345.00** | **$50.00** | **$395.00** |');
    expect(report).toContain('| **Total assets** | **$495.00** |');
    expect(report).toContain('| **Total equity** | **$495.00** |');
    expect(report).toContain('| Put in | $100.00 | $0.00 | $100.00 |');
    expect(report).toContain('**$364.00** of what customers have paid');
    expect(report).toContain('1 transaction(s) this month still need review');
  });

  it('groups a year by tax category, and says what to fix', async () => {
    await callTool('open_account', { account: 'Expenses:Odd', tax_category: null });
    await add('2026-03-01', 'Income:Sales', '-1000.00');
    await add('2026-03-02', 'Income:Refunds', '100.00');
    await add('2026-03-03', 'Expenses:Software', '30.00');
    await add('2026-03-03', 'Expenses:Advertising', '200.00');
    await add('2026-03-04', 'Expenses:Odd', '5.00');
    await add('2025-03-04', 'Expenses:Software', '999.00');
    const report = await callTool('tax_report', { year: '2026' });
    expect(report).toContain('| **Income after refunds** | **$900.00** |');
    expect(report.indexOf('Line 8:')).toBeLessThan(report.indexOf('Line 27b:'));
    expect(report).toContain('| **Total expenses** |  | **$235.00** |');
    expect(report).toContain('- Expenses:Odd has no tax category');
    expect(report).toContain('**$665.00**');
  });
});

it('exports Beancount, and backs it up', async () => {
  await imported(-1234, { review: 'Line\nbreak', meta: { charge: 'ch_1' } });
  const name = await backUp(env);
  const saved = await (await env.FILES.get(name))?.text();
  expect(saved).toBe(await (await send('/ledger.beancount')).text());
  expect(saved).toContain('2026-12-10 ! "Acme \\"Inc\\" \\\\" "Thing"\n');
  expect(saved).toContain('  review: "Line break"\n  charge: "ch_1"\n');
});
