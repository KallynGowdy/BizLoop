import { env } from 'cloudflare:workers';
import { beforeEach, expect, it } from 'vitest';
import { runImport } from '../../src/ledger/import.ts';
import { checkBalances } from '../../src/ledger/plaid.ts';
import { encrypt } from '../../src/ledger/secrets.ts';
import { amounts, callTool, ledger, mockFetch, only, send } from '../helpers.ts';

const CHECKING = 'Assets:Bank:Checking';

type Sent = Record<string, unknown>;

/** A made-up bank connection. Its cursor is how many changes have been read. */
class FakePlaid {
  pageSize = 2;
  changes: { kind: 'added' | 'modified' | 'removed'; transaction: Sent }[] = [];
  balance: number | null = null;
  pending: Sent[] = [];
  errors: string[] = [];
  requests: string[] = [];
  signedIn = true;

  constructor() {
    mockFetch((url, init) => {
      if (url.origin === 'https://api.stripe.com') {
        return url.pathname === '/v1/balance'
          ? { available: [], pending: [] }
          : { data: [], has_more: false };
      }
      expect(url.origin).toBe('https://sandbox.plaid.com');
      this.requests.push(url.pathname);
      return this.answer(url.pathname, JSON.parse(String(init.body)));
    });
  }

  add(id: string, amount: number, extra: Sent = {}, kind: 'added' | 'modified' = 'added') {
    const transaction = {
      transaction_id: id,
      account_id: 'acc-1',
      amount,
      iso_currency_code: 'USD',
      date: '2026-12-10',
      pending: false,
      merchant_name: 'Acme',
      name: 'ACME  PURCHASE',
      ...extra,
    };
    this.changes.push({ kind, transaction });
  }

  remove(id: string) {
    this.changes.push({ kind: 'removed', transaction: { transaction_id: id } });
  }

  private answer(path: string, body: Sent): unknown {
    const fail = (code: string) => Response.json({ error_code: code }, { status: 400 });
    switch (path) {
      case '/link/token/create':
        return { link_token: 'link-1', hosted_link_url: 'https://secure.plaid.com/hl/1' };
      case '/link/token/get':
        return this.signedIn
          ? { link_sessions: [{ results: { item_add_results: [{ public_token: 'public-1' }] } }] }
          : {};
      case '/item/public_token/exchange':
        return { access_token: 'access-1' };
    }
    expect(body.access_token).toBe('access-1');
    if (path === '/accounts/get') {
      const account = { account_id: 'acc-1', name: 'Checking', mask: '1234', type: 'depository' };
      return { accounts: [{ ...account, balances: { current: this.balance } }] };
    }
    if (path === '/transactions/get') {
      return { transactions: this.pending, total_transactions: this.pending.length };
    }
    expect(path).toBe('/transactions/sync');
    const start = Number(body.cursor ?? 0);
    const error = start || !this.errors.length ? null : this.errors.shift();
    if (error) return fail(error);
    const end = Math.min(start + this.pageSize, this.changes.length);
    const page = this.changes.slice(start, end);
    const of = (kind: string) => page.filter((c) => c.kind === kind).map((c) => c.transaction);
    return {
      added: of('added'),
      modified: of('modified'),
      removed: of('removed'),
      next_cursor: String(end),
      has_more: end < this.changes.length,
    };
  }
}

let plaid: FakePlaid;

beforeEach(async () => {
  plaid = new FakePlaid();
});

async function connect() {
  const token = await encrypt(env.TOKEN_KEY ?? '', 'checking', 'access-1');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO bank_connections (name, encrypted_token) VALUES (?, ?)').bind(
      'checking',
      token,
    ),
    env.DB.prepare(
      `INSERT INTO bank_accounts (plaid_id, connection, name, account) VALUES (?, ?, ?, ?)`,
    ).bind('acc-1', 'checking', 'Checking', CHECKING),
  ]);
}

async function run() {
  const results = await runImport(env);
  const failed = results.find((result) => result.error);
  if (failed) throw new Error(failed.error);
  return results;
}

async function upload(
  rows: string[],
  header = 'Date,Description,Debit/Credit',
  account = CHECKING,
) {
  const form = new FormData();
  form.set('account', account);
  form.set('file', new File([[header, ...rows].join('\r\n')], 'bank export.csv'));
  // A real upload has a length, which Request leaves out here.
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  const response = await send('/app/import', {
    method: 'POST',
    body,
    headers: {
      'Content-Type': encoded.headers.get('Content-Type') ?? '',
      'Content-Length': String(body.byteLength),
      Origin: 'https://bizloop.example.com',
    },
  });
  return { status: response.status, page: await response.text() };
}

it('connects a bank, and imports it once its accounts are chosen', async () => {
  expect(await callTool('connect_bank', { name: 'checking' })).toBe(
    'https://secure.plaid.com/hl/1',
  );
  plaid.signedIn = false;
  await expect(callTool('finish_bank_connection', { name: 'checking' })).rejects.toThrow(
    "isn't finished yet",
  );
  plaid.signedIn = true;
  const [account] = JSON.parse(await callTool('finish_bank_connection', { name: 'checking' }));
  expect(account).toEqual({ plaid_id: 'acc-1', name: 'Checking', mask: '1234', account: null });

  const saved = await env.DB.prepare('SELECT * FROM bank_connections').first();
  expect(JSON.stringify(saved)).not.toContain('access-1');

  plaid.add('t1', 12.34);
  await expect(run()).rejects.toThrow('ending in 1234 has no ledger account');
  await callTool('set_bank_account', { plaid_id: 'acc-1', account: CHECKING });
  await run();
  expect(await ledger()).toHaveLength(1);
  await expect(callTool('connect_bank', { name: 'checking' })).rejects.toThrow('already connected');
  await callTool('connect_bank', { name: 'checking', repair: true });
});

it('uses the first rule that matches, and flags what has none', async () => {
  await connect();
  await callTool('add_rule', { match: 'acme', direction: 'out', account: 'Expenses:Software' });
  plaid.add('t1', 12.34, { date: '2026-12-01' });
  plaid.add('t2', -5, { date: '2026-12-02' });
  plaid.add('t3', 19.99, { date: '2026-12-03', merchant_name: 'Google Ads', name: 'GOOGLE *ADS' });
  await run();
  const entries = await ledger();
  expect(entries.map(amounts)).toEqual([
    [`${CHECKING} -12.34`, 'Expenses:Software 12.34'],
    [`${CHECKING} 5.00`, 'Income:Uncategorized -5.00'],
    [`${CHECKING} -19.99`, 'Expenses:Advertising 19.99'],
  ]);
  expect(entries.map((entry) => entry.needs_review)).toEqual([false, true, false]);
  expect(entries[0]).toMatchObject({ payee: 'Acme', narration: 'ACME PURCHASE' });
});

it('skips pending transactions and ones before the start date', async () => {
  await connect();
  plaid.add('t1', 1, { pending: true });
  plaid.add('t2', 2, { date: '2025-12-31' });
  plaid.add('t3', 3);
  await run();
  expect((await only()).import_id).toBe('plaid:t3');
});

it('starts over if transactions change while they are being read', async () => {
  await connect();
  plaid.errors = ['TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'];
  for (let i = 0; i < 5; i++) plaid.add(`t${i}`, 1 + i);
  await run();
  await run();
  expect(await ledger()).toHaveLength(5);
});

it('reports what the bank changed or removed later, and leaves the ledger alone', async () => {
  await connect();
  plaid.add('t1', 10);
  plaid.add('t2', 20);
  await run();
  plaid.add('t1', 11, {}, 'modified');
  plaid.remove('t2');
  await run();
  const { attention } = JSON.parse(await callTool('ledger_status'));
  expect(attention.map((item: { message: string }) => item.message)).toEqual([
    expect.stringContaining('changed plaid:t1 from -$10.00 on 2026-12-10 to -$11.00'),
    expect.stringContaining('removed plaid:t2'),
  ]);
  expect(await ledger()).toHaveLength(2);
  await callTool('resolve_attention', { id: attention[0].id });
  expect(JSON.parse(await callTool('ledger_status')).attention).toHaveLength(1);
});

it('accepts a balance with or without pending transactions', async () => {
  await connect();
  plaid.add('t1', -100);
  plaid.pending = [{ account_id: 'acc-1', amount: 30, pending: true }];
  for (const [balance, matches] of [
    [100, true],
    [70, true],
    [90, false],
  ] as const) {
    plaid.balance = balance;
    await run();
    const checks = await checkBalances(env.DB);
    expect(checks.find((check) => check.account === CHECKING)?.matches).toBe(matches);
  }
});

it('still imports the rest when a bank fails, and says why', async () => {
  await connect();
  plaid.errors = ['ITEM_LOGIN_REQUIRED'];
  expect((await upload(['2026-12-10,Coffee,-4.50'])).page).toContain('added 1');
  const results = await runImport(env);
  expect(results.map((result) => [result.source, Boolean(result.error)])).toEqual([
    ['stripe', false],
    ['plaid:checking', true],
    ['exports', false],
  ]);
  const status = JSON.parse(await callTool('ledger_status'));
  expect(status.last_import.results[1].error).toContain('sign in again');
});

it('refuses to run two imports at once', async () => {
  const [first, second] = await Promise.allSettled([runImport(env), runImport(env)]);
  expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
  await runImport(env);
});

it('adds only the export rows that Plaid left out', async () => {
  await connect();
  plaid.add('t1', 12.34, { date: '2026-12-10' });
  await run();
  const rows = [
    '2026-12-11,ACME PURCHASE,-12.34',
    '2026-12-11,"Coffee, ""large""",-4.50',
    '2026-12-11,"Coffee, ""large""",-4.50',
    '2026-12-12,Transfer,"$1,250.00"',
  ];
  expect((await upload(rows)).page).toContain('Read 4 rows and added 3');
  expect((await upload(rows)).page).toContain('added 0');
  const entries = await ledger();
  expect(entries).toHaveLength(4);
  expect(entries[1]?.narration).toBe('Coffee, "large"');
  const { objects } = await env.FILES.list({ prefix: 'exports/' });
  expect(objects[0]?.key).toMatch(/bank_export\.csv$/);
});

it('lets one transaction match only one row, even from different exports', async () => {
  await connect();
  plaid.add('t1', 5, { date: '2026-12-10' });
  await run();
  await upload(['2026-12-10,Lunch,-5.00']);
  expect((await upload(['2026-12-11,Another lunch,-5.00'])).page).toContain('added 1');
  expect(await ledger()).toHaveLength(2);
});

it('leaves out a Plaid transaction that an export already added, once', async () => {
  await connect();
  await upload(['2026-12-10,Lunch,-5.00']);
  plaid.add('t1', 5, { date: '2026-12-11' });
  await run();
  expect(await ledger()).toHaveLength(1);
  plaid.add('t2', 5, { date: '2026-12-10' });
  await run();
  expect(await ledger()).toHaveLength(2);
});

it('explains an export it cannot read', async () => {
  const bad = await upload(['2026-12-10,Coffee,-4.50', '2026-12-10,<b>Tea</b>,4.555']);
  expect(bad.status).toBe(400);
  expect(bad.page).toContain('Row 3 can&#39;t be read');
  expect((await upload(['x'], 'Something')).page).toContain('It needs the columns');
  expect(await ledger()).toEqual([]);
});

it('reads US dates and an Amount column', async () => {
  await upload(['12/9/2026,Coffee,-4.50'], 'Date,Description,Amount');
  expect((await only()).date).toBe('2026-12-09');
});

it('keeps importing a renamed account, without adding anything twice', async () => {
  const renamed = 'Assets:Bank:Main';
  await connect();
  plaid.add('t1', 5, { date: '2026-12-08' });
  await run();
  await upload(['2026-12-10,Lunch,-4.00']);
  await callTool('rename_account', { account: CHECKING, new_name: renamed });
  // The old name is free again, and is a different account.
  await callTool('open_account', { account: CHECKING, tax_category: null });

  expect((await upload(['2026-12-10,Lunch,-4.00'], undefined, renamed)).page).toContain('added 0');
  expect((await upload(['2026-12-10,Lunch,-4.00'])).page).toContain('added 1');
  plaid.add('t2', 6, { date: '2026-12-11' });
  await run();
  const sources = (await ledger()).map((entry) => entry.source_account);
  expect(sources.filter((source) => source === renamed)).toHaveLength(3);
  expect(sources).toHaveLength(4);
});

it('does not close an account that a bank is imported into', async () => {
  await connect();
  await expect(callTool('close_account', { account: CHECKING })).rejects.toThrow(
    '1 bank account(s) are imported into it',
  );
});
