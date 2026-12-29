import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../../src/index.ts';
import { runImport, withLock } from '../../src/ledger/import.ts';
import { checkBalances } from '../../src/ledger/plaid.ts';
import { decrypt, encrypt } from '../../src/ledger/secrets.ts';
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
  save = true,
) {
  const form = new FormData();
  if (save) form.set('save', 'yes');
  form.set('account', account);
  form.set('file', new File([[header, ...rows].join('\r\n')], 'bank export.csv'));
  // A real upload has a length, which Request leaves out here.
  const encoded = new Response(form);
  const body = await encoded.arrayBuffer();
  const response = await send('/app/api/import', {
    method: 'POST',
    body,
    headers: {
      'Content-Type': encoded.headers.get('Content-Type') ?? '',
      'Content-Length': String(body.byteLength),
      Origin: 'https://bizloop.example.com',
    },
  });
  const text = await response.text();
  const answer = response.ok ? JSON.parse(text) : { error: text };
  return { status: response.status, ...answer };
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
  expect((await upload(['2026-12-10,Coffee,-4.50'])).added).toBe(1);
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
  expect((await upload(rows)).added).toBe(3);
  expect((await upload(rows)).added).toBe(0);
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
  expect((await upload(['2026-12-11,Another lunch,-5.00'])).added).toBe(1);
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
  expect(bad.error).toBe("Row 3 can't be read");
  expect((await upload(['x'], 'Something')).error).toContain('It needs the columns');
  expect(await ledger()).toEqual([]);
});

it('reads US dates and an Amount column', async () => {
  await upload(['12/9/2026,Coffee,-4.50'], 'Date,Description,Amount');
  expect((await only()).date).toBe('2026-12-09');
});

it("reads Bluevine's own export", async () => {
  const header = 'Date,Description,Debit/Credit,Balance,Name,Additional information';
  const rows = [
    '2026-12-03,"GOOGLE *ADS123,  EXAMPLE, CA",-27.33,"1,472.67",,',
    '2026-12-05,TRANSFER,"1,000.00","2,472.67",,',
  ];
  expect((await upload(rows, header)).added).toBe(2);
  expect((await ledger()).map((entry) => [entry.narration, ...amounts(entry)])).toEqual([
    ['GOOGLE *ADS123, EXAMPLE, CA', `${CHECKING} -27.33`, 'Expenses:Advertising 27.33'],
    ['TRANSFER', `${CHECKING} 1000.00`, 'Income:Uncategorized -1000.00'],
  ]);
});

it('reads a column each for money going out and coming in', async () => {
  const header = 'Transaction Date,Posting Date,Description,Debit,Credit';
  const read = async (...rows: string[]) => upload(rows, header);
  await read('12/8/2026,12/9/2026,Coffee,4.50,', '12/8/2026,12/10/2026,Refund,0.00,"1,000.00"');
  expect((await ledger()).map((entry) => [entry.date, amounts(entry)[0]])).toEqual([
    ['2026-12-09', `${CHECKING} -4.50`],
    ['2026-12-10', `${CHECKING} 1000.00`],
  ]);
  for (const amounts of ['1.00,1.00', ',']) {
    expect((await read(`12/8/2026,12/9/2026,Odd,${amounts}`)).error).toBe("Row 2 can't be read");
  }
});

it('says what an export would add, without adding it', async () => {
  await connect();
  plaid.add('t1', 12.34, { date: '2026-12-10' });
  await run();
  const check = (rows: string[], account = CHECKING) =>
    upload(rows, undefined, account, false) as Promise<Record<string, unknown>>;
  const rows = [
    '2026-12-12,Transfer,"$1,250.00"',
    '2026-12-11,ACME PURCHASE,-12.34',
    '2026-12-11,Coffee,-4.50',
    '2025-12-31,Too early,-1.00',
  ];
  expect(await check(rows)).toMatchObject({
    rows: 4,
    from: '2025-12-31',
    to: '2026-12-12',
    money_in: '1250.00',
    money_out: '-17.84',
    new: 2,
    known: 1,
    too_early: 1,
    examples: [
      { date: '2026-12-11', description: 'Coffee', amount: '-4.50' },
      { date: '2026-12-12', description: 'Transfer', amount: '1250.00' },
    ],
  });
  expect(await ledger()).toHaveLength(1);
  expect((await env.FILES.list({ prefix: 'exports/' })).objects).toEqual([]);

  expect((await upload(rows)).added).toBe(2);
  expect(await check([...rows, '2026-12-11,Coffee,-4.50'])).toMatchObject({ new: 1, known: 3 });
  expect((await check([])).error).toBe('It has no transactions');
  expect((await check(rows, 'Expenses:Hosting')).error).toContain('Choose a bank or card');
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

  expect((await upload(['2026-12-10,Lunch,-4.00'], undefined, renamed)).added).toBe(0);
  expect((await upload(['2026-12-10,Lunch,-4.00'])).added).toBe(1);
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

it('uses rules for exports too, and leaves what was already imported alone', async () => {
  await upload(['2026-12-10,PAPER SHOP #12,-5.00']);
  await callTool('add_rule', { match: 'paper shop', account: 'Expenses:Software' });
  await upload(['2026-12-20,PAPER SHOP #12,-6.00']);
  expect((await ledger()).map((entry) => [amounts(entry)[1], entry.needs_review])).toEqual([
    ['Expenses:Uncategorized 5.00', true],
    ['Expenses:Software 6.00', false],
  ]);
});

it('reads line breaks in quotes and blank lines, but not a quote that never ends', async () => {
  await upload(['2026-12-10,"Two\r\nlines",-1.00', '', ',,', '2026-12-11,Next,-2.00']);
  expect((await ledger()).map((entry) => entry.narration)).toEqual(['Two lines', 'Next']);
  const bad = await upload(['2026-12-12,"Never ends,-1.00']);
  expect(bad).toEqual({ status: 400, error: "A quote in it isn't closed" });
});

it('refuses a file that is too big, or does not say how big it is', async () => {
  for (const headers of [{ 'Content-Length': '5000001' }, undefined]) {
    const response = await send('/app/api/import', {
      method: 'POST',
      body: 'x',
      ...(headers && { headers }),
    });
    expect(response.status).toBe(413);
  }
});

it('does not add an export to a closed account, or while another import runs', async () => {
  const card = 'Liabilities:CreditCard';
  await callTool('close_account', { account: card });
  expect((await upload(['2026-12-10,Lunch,-4.00'], undefined, card)).error).toContain('is open');

  await env.DB.prepare('UPDATE import_lock SET held_until = ?')
    .bind(Date.now() + 60_000)
    .run();
  expect((await upload(['2026-12-10,Lunch,-4.00'])).error).toContain('already running');
  expect(await ledger()).toEqual([]);
});

it('gives up on a bank whose transactions never stop changing', async () => {
  await connect();
  plaid.add('t1', 5);
  plaid.errors = Array(20).fill('TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION');
  await expect(run()).rejects.toThrow('kept changing');
  expect(await ledger()).toEqual([]);
});

describe('saved bank tokens', () => {
  const key = env.TOKEN_KEY ?? '';

  it('can be read only with the same key, and for the same bank', async () => {
    const saved = await encrypt(key, 'checking', 'access-1');
    expect(await decrypt(key, 'checking', saved)).toBe('access-1');
    // Never the same twice, or two could be compared.
    expect(await encrypt(key, 'checking', 'access-1')).not.toBe(saved);
    const other = btoa('f'.repeat(32));
    for (const read of [decrypt(key, 'card', saved), decrypt(other, 'checking', saved)]) {
      await expect(read).rejects.toThrow("can't be read");
    }
  });

  it('need a key that is long enough', async () => {
    for (const bad of ['', 'not base64!', btoa('short')]) {
      await expect(encrypt(bad, 'checking', 'access-1')).rejects.toThrow('must be 32 bytes');
    }
  });
});

describe('the daily run', () => {
  const daily = () => worker.scheduled({} as never, env);
  const backups = async () => (await env.FILES.list({ prefix: 'backups/' })).objects.length;

  it('imports and backs up', async () => {
    await connect();
    plaid.add('t1', 12.34);
    await daily();
    expect(await ledger()).toHaveLength(1);
    expect(await backups()).toBe(1);
  });

  it('still backs up if a bank fails, and names only the bank', async () => {
    await connect();
    await upload(['2026-12-10,Private purchase,-4.50']);
    plaid.errors = ['ITEM_LOGIN_REQUIRED'];
    await expect(daily()).rejects.toThrow(/^Couldn't import from plaid:checking$/);
    expect(await backups()).toBe(1);
  });

  it('still backs up if another import is running', async () => {
    await withLock(env.DB, () => expect(daily()).rejects.toThrow('already running'));
    expect(await backups()).toBe(1);
  });

  it('keeps backups for 5 years, and deletes only backups', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2032-03-10T12:00:00Z') });
    try {
      const kept = ['backups/2027-03-10.beancount', 'backups/notes.txt', 'exports/2020-01-01.csv'];
      const old = ['backups/2026-12-31.beancount', 'backups/2027-03-09.beancount'];
      for (const name of [...kept, ...old]) await env.FILES.put(name, 'made up');
      await daily();
      const names = (await env.FILES.list()).objects.map(({ key }) => key);
      expect(names.sort()).toEqual([...kept, 'backups/2032-03-10.beancount'].sort());
    } finally {
      vi.useRealTimers();
    }
  });
});
