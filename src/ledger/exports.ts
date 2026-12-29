/**
 * Adds transactions that Plaid leaves out, from the bank's own CSV export.
 *
 * Some banks don't send everything to Plaid, such as debit card purchases. An export has
 * them along with everything else, so each row is compared with the ledger and only
 * what's missing is added.
 */
import { insertTransactions, type NewTransaction } from './books.ts';
import { bankTransaction, loadRules } from './rules.ts';
import { chunks, daysBetween, isDate, parseCents } from './values.ts';

/** Plaid and an export can disagree by a day about when something posted. */
const MATCH_DAYS = 1;

export interface Row {
  date: string;
  description: string;
  cents: number;
}

/** A row with an ID, which is the same each time it's uploaded to the same account. */
type SavedRow = Row & { key: string; account: string };

interface Change {
  key: string;
  date: string;
  cents: number;
}

export function parseExport(csv: string): Row[] {
  const [header, ...lines] = parseCsv(csv.replace(/^\uFEFF/, ''));
  const names = (header ?? []).map((name) => name.trim().toLowerCase());
  // The first of these that the file has.
  const column = (...options: string[]) =>
    names.indexOf(options.find((option) => names.includes(option)) ?? '-');
  const [date, description, amount, debit, credit] = [
    column('date', 'posting date', 'posted date', 'post date', 'transaction date'),
    column('description'),
    column('debit/credit', 'amount'),
    column('debit'),
    column('credit'),
  ];
  if (date < 0 || description < 0 || (amount < 0 && (debit < 0 || credit < 0))) {
    throw new Error(
      'It needs the columns Date, Description, and Debit/Credit or Amount. ' +
        'Debit and Credit can also be two columns',
    );
  }
  const cents = (fields: string[]) =>
    amount >= 0
      ? parseAmount(fields[amount])
      : parseEither(fields[debit]?.trim(), fields[credit]?.trim());
  const rows = lines
    .map((fields, index) => ({ fields, number: index + 2 }))
    .filter(({ fields }) => fields.some((field) => field.trim()))
    .map(({ fields, number }) => {
      try {
        return {
          date: parseDate((fields[date] ?? '').trim()),
          description: (fields[description] ?? '').split(/\s+/).filter(Boolean).join(' '),
          cents: cents(fields),
        };
      } catch {
        throw new Error(`Row ${number} can't be read`);
      }
    });
  if (!rows.length) throw new Error('It has no transactions');
  return rows;
}

function parseAmount(text = ''): number {
  return parseCents(text.replace(/[$,\s]/g, ''));
}

/** For banks with a column each for money going out and coming in. Some write 0 in the other. */
function parseEither(debit: string | undefined, credit: string | undefined): number {
  const [out, into] = [debit, credit].map((text) => (text ? Math.abs(parseAmount(text)) : 0));
  if ((!debit && !credit) || (out && into)) throw new Error('Not one amount');
  return into || 0 - (out ?? 0);
}

function parseDate(text: string): string {
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const date = us ? `${us[3]}-${us[1]?.padStart(2, '0')}-${us[2]?.padStart(2, '0')}` : text;
  if (!isDate(date)) throw new Error('Not a date');
  return date;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const character = text[i] as string;
    if (quoted) {
      if (character !== '"') field += character;
      else if (text[i + 1] === '"') field += text[++i];
      else quoted = false;
    } else if (character === '"' && !field) quoted = true;
    else if (character === ',' || character === '\n') {
      rows.at(-1)?.push(field);
      field = '';
      if (character === '\n') rows.push([]);
    } else if (character !== '\r') field += character;
  }
  if (quoted) throw new Error("A quote in it isn't closed");
  rows.at(-1)?.push(field);
  return rows;
}

export async function identify(db: D1Database, account: string, rows: Row[]): Promise<SavedRow[]> {
  const key = await db
    .prepare('SELECT export_key FROM accounts WHERE name = ?')
    .bind(account)
    .first<string>('export_key');
  if (!key) throw new Error(`Not an account: ${account}`);
  const seen = new Map<string, number>();
  const saved = [];
  for (const row of rows) {
    // The export has no IDs of its own. The number tells two equal purchases on the
    // same day apart.
    const text = JSON.stringify([key, row.date, row.description, row.cents]);
    const number = seen.get(text) ?? 0;
    seen.set(text, number + 1);
    saved.push({ ...row, account, key: `export:${await hash(`${text}#${number}`)}` });
  }
  return saved;
}

/** Statements that remember an export's rows. One that's in several exports counts once. */
export function saveRows(db: D1Database, rows: SavedRow[]): D1PreparedStatement[] {
  return chunks(rows, 1000).map((group) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO export_rows (import_id, account, date, description, cents)
         SELECT value->>'key', value->>'account', value->>'date', value->>'description',
           value->>'cents' FROM json_each(?)`,
      )
      .bind(JSON.stringify(group)),
  );
}

async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 10)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** Adds the rows that aren't in the ledger yet, from every export. */
export async function importExports(db: D1Database, startDate: string): Promise<number> {
  const rules = await loadRules(db);
  const { results: accounts } = await db
    .prepare('SELECT DISTINCT account FROM export_rows')
    .all<{ account: string }>();
  let added = 0;
  for (const { account } of accounts) {
    const missing = await findMissing(db, account, startDate);
    const transactions = missing.map((row) =>
      bankTransaction(rules, {
        import_id: row.key,
        date: row.date,
        cents: row.cents,
        payee: '',
        narration: row.description,
        account,
      }),
    );
    if (transactions.length) await db.batch(insertTransactions(db, transactions));
    added += transactions.length;
  }
  return added;
}

/** An account's export rows that aren't in the ledger, counting `given` as if it were saved. */
export async function findMissing(
  db: D1Database,
  account: string,
  startDate: string,
  given: SavedRow[] = [],
): Promise<(Row & { key: string })[]> {
  const { results: saved } = await db
    .prepare(
      `SELECT import_id AS key, date, description, cents,
         EXISTS (SELECT 1 FROM transactions t WHERE t.import_id = r.import_id) AS added
       FROM export_rows r WHERE account = ?`,
    )
    .bind(account)
    .all<Row & { key: string; added: number }>();
  const keys = new Set(saved.map((row) => row.key));
  const rows = [...saved.filter((row) => !row.added), ...given.filter((row) => !keys.has(row.key))]
    .filter((row) => row.date >= startDate)
    .sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
  // Every missing row competes for a match, not only new ones. Otherwise two rows from
  // different exports could both match one transaction.
  const others = (await changes(db, account)).filter((c) => !c.key.startsWith('export:'));
  const known = pair(rows, others);
  return rows.filter((row) => !known.has(row.key));
}

/**
 * Leaves out Plaid transactions that an export already added. The statements remember
 * each match, so one row can't stand for two transactions.
 */
export async function dropExported(
  db: D1Database,
  transactions: NewTransaction[],
): Promise<{ transactions: NewTransaction[]; statements: D1PreparedStatement[] }> {
  const { results } = await db
    .prepare('SELECT plaid_import_id, export_import_id FROM export_matches')
    .all<{ plaid_import_id: string; export_import_id: string }>();
  const dropped = new Set(results.map((row) => row.plaid_import_id));
  const used = new Set(results.map((row) => row.export_import_id));
  const statements: D1PreparedStatement[] = [];
  for (const account of new Set(transactions.map((t) => t.source_account as string))) {
    const exported = (await changes(db, account)).filter(
      (c) => c.key.startsWith('export:') && !used.has(c.key),
    );
    const fresh = transactions
      .filter((t) => t.source_account === account && !dropped.has(t.import_id as string))
      .map((t) => ({
        key: t.import_id as string,
        date: t.date,
        cents: t.postings.find((p) => p.account === account)?.cents ?? 0,
      }));
    for (const [plaid, row] of pair(fresh, exported)) {
      dropped.add(plaid);
      statements.push(
        db
          .prepare('INSERT INTO export_matches (plaid_import_id, export_import_id) VALUES (?, ?)')
          .bind(plaid, row),
      );
    }
  }
  return {
    transactions: transactions.filter((t) => !dropped.has(t.import_id as string)),
    statements,
  };
}

/** What each transaction did to an account. */
async function changes(db: D1Database, account: string): Promise<Change[]> {
  const { results } = await db
    .prepare(
      `SELECT COALESCE(t.import_id, 'manual:' || t.id) AS key, t.date, SUM(p.cents) AS cents
       FROM transactions t JOIN postings p ON p.transaction_id = t.id
       WHERE p.account = ? GROUP BY t.id HAVING SUM(p.cents) <> 0`,
    )
    .bind(account)
    .all<Change>();
  return results;
}

/** Matches each change with at most one other of the same amount, closest dates first. */
export function pair(left: Change[], right: Change[]): Map<string, string> {
  const byAmount = Map.groupBy(right, (change) => change.cents);
  const options = left
    .flatMap((a) =>
      (byAmount.get(a.cents) ?? []).map((b) => ({
        days: Math.abs(daysBetween(a.date, b.date)),
        left: a.key,
        right: b.key,
      })),
    )
    .filter((option) => option.days <= MATCH_DAYS)
    .sort(
      (a, b) => a.days - b.days || a.left.localeCompare(b.left) || a.right.localeCompare(b.right),
    );
  const pairs = new Map<string, string>();
  const used = new Set<string>();
  for (const option of options) {
    if (pairs.has(option.left) || used.has(option.right)) continue;
    pairs.set(option.left, option.right);
    used.add(option.right);
  }
  return pairs;
}
