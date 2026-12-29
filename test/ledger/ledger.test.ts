import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { logChange } from '../../src/changes.ts';
import { insertTransactions, type NewTransaction } from '../../src/ledger/books.ts';
import { backUp } from '../../src/ledger/import.ts';
import { bankTransaction } from '../../src/ledger/rules.ts';
import { decimal, isDate, localDate, money, parseCents } from '../../src/ledger/values.ts';
import { amounts, callTool, context, ledger, only, send } from '../helpers.ts';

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

  it("moves only what's uncategorized, whatever else is in a transaction", async () => {
    const sale = bankTransaction([], {
      import_id: 'stripe:1',
      date: '2026-08-31',
      cents: 970,
      payee: 'Stripe',
      narration: 'Charge',
      account: 'Assets:Stripe',
    });
    sale.postings[1] = { account: 'Income:Uncategorized', cents: -1000 };
    sale.postings.push({ account: 'Expenses:StripeFees', cents: 30 });
    await env.DB.batch(insertTransactions(env.DB, [sale]));
    const { id } = await only();
    const set = (account: string) =>
      callTool('categorize_transactions', { items: [{ id, account }] });
    await set('Income:Sales');
    expect(amounts(await only())).toEqual([
      'Assets:Stripe 9.70',
      'Income:Sales -10.00',
      'Expenses:StripeFees 0.30',
    ]);
    // Now nothing says which side to move.
    await expect(set('Income:Refunds')).rejects.toThrow('more than one posting');
  });

  it('categorizes many at once, also ones added by hand', async () => {
    const ids: string[] = [];
    for (let day = 10; day < 13; day++) {
      ids.push((await add(`2026-08-${day}`, 'Expenses:Uncategorized', '1.00')).id);
    }
    const count = async () => JSON.parse(await callTool('ledger_status')).transactions;
    expect(await count()).toMatchObject({ total: 3, uncategorized: 3 });
    const items = ids.map((id) => ({ id, account: 'Expenses:Hosting' }));
    await expect(
      callTool('categorize_transactions', { items: [...items, items[0]] }),
    ).rejects.toThrow('in there twice');
    await callTool('categorize_transactions', { items: items.slice(0, 2) });
    expect(await count()).toMatchObject({ total: 3, uncategorized: 1 });
    const { changes: history } = JSON.parse(
      await callTool('list_changes', { action: 'categorize_transactions' }),
    );
    expect(history.map((change: { details: object }) => change.details)).toEqual(
      [ids[1], ids[0]].map((id) => ({
        id,
        before: 'Expenses:Uncategorized',
        after: 'Expenses:Hosting',
      })),
    );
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

  it('deletes a rule, and records what it was', async () => {
    const [first, ...rest] = JSON.parse(await callTool('list_rules'));
    expect(JSON.parse(await callTool('delete_rule', { id: first.id }))).toEqual(rest);
    expect(await changes()).toMatchObject([
      { action: 'delete_rule', details: JSON.stringify(first) },
    ]);
    await expect(callTool('delete_rule', { id: first.id })).rejects.toThrow('no rule');
    expect(await changes()).toHaveLength(1);
  });

  it('refuses a rule for an account that does not exist', async () => {
    await expect(
      callTool('add_rule', { match: 'acme', account: 'Expenses:Nothing' }),
    ).rejects.toThrow('Not an account: Expenses:Nothing');
    expect(JSON.parse(await callTool('list_rules'))).toHaveLength(2);
  });
});

describe('rules', () => {
  const rule = (match: string, direction: 'in' | 'out' | null, account: string, id = 1) => ({
    id,
    match,
    direction,
    account,
  });
  const file = (rules: ReturnType<typeof rule>[], cents: number, narration = 'ACME 123') =>
    bankTransaction(rules, {
      import_id: 'plaid:1',
      date: '2026-12-10',
      cents,
      payee: '',
      narration,
      account: CHECKING,
    });

  it('match any case, in only the direction they are for', () => {
    const rules = [
      rule('acme', 'in', 'Income:Sales'),
      rule('acme', 'out', 'Expenses:Software'),
      rule('^acme', null, 'Expenses:Hosting'),
    ];
    expect(file(rules, 500).postings[1]).toEqual({ account: 'Income:Sales', cents: -500 });
    expect(file(rules, -500).postings[1]).toEqual({ account: 'Expenses:Software', cents: 500 });
    expect(file(rules.slice(2), 500).postings[1]?.account).toBe('Expenses:Hosting');
  });

  it('leave the rest uncategorized, and marked for review', () => {
    const rules = [rule('acme', 'out', 'Expenses:Software')];
    for (const [cents, account] of [
      [500, 'Income:Uncategorized'],
      [-500, 'Expenses:Uncategorized'],
    ] as const) {
      const entry = file(rules, cents, cents > 0 ? 'ACME' : 'Other');
      expect(entry).toMatchObject({ needs_review: true, postings: [{}, { account }] });
    }
    expect(file(rules, -500).needs_review).toBe(false);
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
  expect(await find({ uncategorized: true })).toBe(1);
  expect(await find({ uncategorized: false })).toBe(2);
  expect(await find({ text: 'INC' })).toBe(1);
  expect(JSON.parse(await callTool('list_transactions', { limit: 1 })).more).toBe(true);
});

it('says which business it is for', async () => {
  expect(JSON.parse(await callTool('ledger_status')).business).toBe('Test business');
  const settings = { BUSINESS: 'Other business' };
  const me = await send('/app/api/me', {}, context(), settings);
  expect(await me.json()).toMatchObject({ business: 'Other business' });
});

it("leaves other areas' changes out of its history", async () => {
  await env.DB.batch([
    logChange(env.DB, 'a@example.com', 'publish_ad_draft', { id: 1 }, 'google-ads'),
    logChange(env.DB, 'a@example.com', 'add_rule', { id: 1 }),
  ]);
  const { changes: history } = JSON.parse(await callTool('list_changes'));
  expect(history.map((change: { action: string }) => change.action)).toEqual(['add_rule']);
});

describe('accounts', () => {
  const HOSTING = 'Expenses:Hosting';
  const rename = (account: string, new_name: string) =>
    callTool('rename_account', { account, new_name });
  const list = async () => JSON.parse(await callTool('list_accounts')) as { name: string }[];

  it('records the tax category there was before', async () => {
    for (const tax_category of ['Line 9', null]) {
      await callTool('open_account', { account: 'Expenses:Travel', tax_category });
    }
    const { changes: history } = JSON.parse(await callTool('list_changes'));
    expect(history.map((change: { details: object }) => change.details)).toEqual([
      {
        name: 'Expenses:Travel',
        before: { tax_category: 'Line 9' },
        after: { tax_category: null },
      },
      { name: 'Expenses:Travel', before: null, after: { tax_category: 'Line 9' } },
    ]);
  });

  it('renames an account in transactions and rules, and keeps its tax category', async () => {
    await add('2026-08-31', HOSTING, '1.00');
    await callTool('add_rule', { match: 'acme', account: HOSTING });
    await rename(HOSTING, 'Expenses:Servers');
    expect(amounts(await only())[0]).toBe('Expenses:Servers 1.00');
    expect(JSON.parse(await callTool('list_rules')).at(-1).account).toBe('Expenses:Servers');
    const accounts = await list();
    expect(accounts.find((account) => account.name === HOSTING)).toBeUndefined();
    expect(accounts.find((account) => account.name === 'Expenses:Servers')).toMatchObject({
      balance: '1.00',
      tax_category: 'Line 27b: Other expenses',
    });
    const { changes: history } = JSON.parse(await callTool('list_changes', { limit: 1 }));
    expect(history).toMatchObject([
      { action: 'rename_account', details: { before: HOSTING, after: 'Expenses:Servers' } },
    ]);
  });

  it('refuses a rename that would merge, change the kind, or break imports', async () => {
    const before = await list();
    await expect(rename(HOSTING, 'Expenses:Software')).rejects.toThrow("can't merge");
    await expect(rename(HOSTING, 'Assets:Hosting')).rejects.toThrow('must stay under Expenses');
    await expect(rename('Assets:Stripe', 'Assets:Other')).rejects.toThrow("can't be renamed");
    await expect(rename('Expenses:Nope', 'Expenses:Other')).rejects.toThrow('Not an account');
    expect(await list()).toEqual(before);
  });

  it('closes an account to anything new, but lets its past be corrected', async () => {
    const { id } = await add('2026-08-31', HOSTING, '1.00');
    await callTool('close_account', { account: HOSTING });
    await expect(add('2026-08-31', HOSTING, '1.00')).rejects.toThrow(`Closed: ${HOSTING}`);
    await expect(callTool('add_rule', { match: 'acme', account: HOSTING })).rejects.toThrow(
      'Closed',
    );
    await callTool('update_transaction', { id, payee: 'Renamed' });
    expect((await only()).payee).toBe('Renamed');
    expect(await callTool('monthly_report', { month: '2026-08' })).toContain('| Hosting | $1.00');
    await callTool('reopen_account', { account: HOSTING });
    await add('2026-08-31', HOSTING, '1.00');
  });

  it('says what has to happen before an account can close', async () => {
    const close = (account: string) => callTool('close_account', { account });
    await add('2026-08-31', CHECKING, '5.00', 'Equity:OwnerContributions');
    await expect(close(CHECKING)).rejects.toThrow('it still holds 5.00');
    await expect(close('Expenses:Advertising')).rejects.toThrow('1 rule(s) use it');
    await expect(close('Income:Refunds')).rejects.toThrow("can't be closed");
  });

  it('closes after the last transaction, and exports that', async () => {
    await add('2099-01-02', HOSTING, '1.00');
    await callTool('close_account', { account: HOSTING });
    const saved = await (await send('/app/ledger.beancount')).text();
    expect(saved).toContain('\n2099-01-02 close Expenses:Hosting\n');
  });
});

describe('summarize', () => {
  const ask = async (question: object) =>
    JSON.parse(await callTool('summarize', { account: 'Expenses', ...question }));

  it('adds up by payee, account and month', async () => {
    await add('2026-03-31', 'Expenses:Hosting', '1.10');
    await add('2026-04-01', 'Expenses:Hosting', '2.20');
    await add('2026-04-02', 'Expenses:Software', '30.00');
    await add('2026-04-03', 'Income:Sales', '-99.00');
    await imported(-1234, { payee: '', narration: 'Coffee' }).catch(() => {}); // it's saved
    expect(await ask({ group_by: ['payee'] })).toEqual({
      total: { amount: '45.64', transactions: 4, to_review: 1 },
      groups: [
        { payee: 'Acme', amount: '33.30', transactions: 3, to_review: 0 },
        { payee: 'Coffee', amount: '12.34', transactions: 1, to_review: 1 },
      ],
      more: false,
    });
    const april = await ask({
      group_by: ['month', 'account'],
      from: '2026-04-01',
      to: '2026-04-30',
    });
    expect(april.groups).toMatchObject([
      { month: '2026-04', account: 'Expenses:Software', amount: '30.00' },
      { month: '2026-04', account: 'Expenses:Hosting', amount: '2.20' },
    ]);
    expect((await ask({ account: 'Expenses:Host', group_by: ['month'] })).groups).toEqual([]);
    expect((await ask({ group_by: ['month'], text: 'coff' })).total.amount).toBe('12.34');
  });

  it('counts a split transaction once, and totals what the limit leaves out', async () => {
    await callTool('add_transaction', {
      date: '2026-05-01',
      payee: 'Acme',
      description: 'Split',
      postings: [
        { account: 'Expenses:Hosting', amount: '1.00' },
        { account: 'Expenses:Software', amount: '2.00' },
        { account: CHECKING, amount: '-3.00' },
      ],
    });
    const { total, groups, more } = await ask({ group_by: ['account'], limit: 1 });
    expect(total).toEqual({ amount: '3.00', transactions: 1, to_review: 0 });
    expect(groups).toHaveLength(1);
    expect(more).toBe(true);
  });
});

it('shows the history of a transaction, even a deleted one', async () => {
  const { id } = await add('2026-08-31', 'Expenses:Hosting', '12.34');
  await add('2026-08-31', 'Expenses:Hosting', '1.00');
  await callTool('update_transaction', { id, payee: 'Renamed' });
  await callTool('delete_transaction', { id });
  const list = async (filter: Record<string, unknown>) =>
    JSON.parse(await callTool('list_changes', filter));
  const { changes: history } = await list({ transaction_id: id });
  expect(history.map((change: { action: string }) => change.action)).toEqual([
    'delete_transaction',
    'update_transaction',
    'add_transaction',
  ]);
  expect(history[1]).toMatchObject({
    who: 'owner@example.com',
    details: { before: { payee: 'Acme' }, after: { payee: 'Renamed' } },
  });
  expect(history[0].details.postings[0]).toMatchObject({ amount: '12.34' });
  const first = await list({ limit: 3 });
  expect(first.more).toBe(true);
  const rest = await list({ limit: 3, before_id: first.changes[2].id });
  expect(rest).toMatchObject({ changes: [{ action: 'add_transaction' }], more: false });
  expect((await list({ action: 'delete_transaction' })).changes).toHaveLength(1);
});

it('finds each categorized transaction in the history', async () => {
  const { id } = await imported();
  await callTool('categorize_transactions', { items: [{ id, account: 'Expenses:Software' }] });
  const { changes: history } = JSON.parse(await callTool('list_changes', { transaction_id: id }));
  expect(history).toMatchObject([
    {
      action: 'categorize_transactions',
      details: { before: 'Expenses:Uncategorized', after: 'Expenses:Software' },
    },
  ]);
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
  expect(saved).toBe(await (await send('/app/ledger.beancount')).text());
  expect(saved).toContain('2026-12-10 ! "Acme \\"Inc\\" \\\\" "Thing"\n');
  expect(saved).toContain('  review: "Line break"\n  charge: "ch_1"\n');
});
