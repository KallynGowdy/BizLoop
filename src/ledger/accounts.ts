/** Opens, renames and closes the ledger's accounts. */
import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import { IMPORTER_ACCOUNTS } from './books.ts';
import { withLock } from './import.ts';
import { decimal, localDate } from './values.ts';

interface Account {
  name: string;
  tax_category: string | null;
  closed_on: string | null;
  export_key: string;
}

/** Every column that names an account. */
const REFERENCES = [
  ['postings', 'account'],
  ['transactions', 'source_account'],
  ['rules', 'account'],
  ['stripe_products', 'account'],
  ['bank_accounts', 'account'],
  ['stripe_accounts', 'account'],
  ['export_rows', 'account'],
  ['reported_balances', 'account'],
] as const;

/** Opens an account, or sets the tax category of one that exists. */
export async function openAccount(
  db: D1Database,
  who: string,
  name: string,
  taxCategory: string | null,
): Promise<void> {
  const before = await findAccount(db, name);
  await db.batch([
    db
      .prepare(
        `INSERT INTO accounts (name, tax_category, export_key) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET tax_category = excluded.tax_category`,
      )
      .bind(name, taxCategory, crypto.randomUUID()),
    logChange(db, who, 'open_account', {
      name,
      before: before && { tax_category: before.tax_category },
      after: { tax_category: taxCategory },
    }),
  ]);
}

/** Renames an account everywhere it's used, including in past transactions. */
export async function renameAccount(
  db: D1Database,
  who: string,
  from: string,
  to: string,
): Promise<void> {
  refuseImporterAccount(from, 'renamed');
  if (kind(from) !== kind(to)) {
    throw new Error(
      `${from} must stay under ${kind(from)}, or past reports would change what they count`,
    );
  }
  // An import under way could still be using the old name.
  await withLock(db, async () => {
    const { export_key } = await requireAccount(db, from);
    if (await findAccount(db, to)) {
      throw new Error(`${to} already exists. Renaming can't merge two accounts`);
    }
    await db.batch([
      // The new name has to exist before anything can point to it.
      db
        .prepare(
          `INSERT INTO accounts (name, tax_category, closed_on)
           SELECT ?, tax_category, closed_on FROM accounts WHERE name = ?`,
        )
        .bind(to, from),
      ...REFERENCES.map(([table, column]) =>
        db.prepare(`UPDATE ${table} SET ${column} = ?1 WHERE ${column} = ?2`).bind(to, from),
      ),
      db.prepare('DELETE FROM accounts WHERE name = ?').bind(from),
      // The key is unique, so the old account has to be gone first.
      db.prepare('UPDATE accounts SET export_key = ? WHERE name = ?').bind(export_key, to),
      logChange(db, who, 'rename_account', { before: from, after: to }),
    ]);
  });
}

/** Closes an account to new transactions. Its past ones stay in the reports. */
export async function closeAccount(env: Env, who: string, name: string): Promise<string> {
  const db = env.DB;
  refuseImporterAccount(name, 'closed');
  return withLock(db, async () => {
    const account = await requireAccount(db, name);
    if (account.closed_on) throw new Error(`${name} is already closed`);
    const found = await db
      .prepare(
        `SELECT
           (SELECT COALESCE(SUM(cents), 0) FROM postings WHERE account = ?1) AS cents,
           (SELECT MAX(t.date) FROM transactions t JOIN postings p ON p.transaction_id = t.id
            WHERE p.account = ?1) AS latest,
           (SELECT COUNT(*) FROM rules WHERE account = ?1) AS rules,
           (SELECT COUNT(*) FROM stripe_products WHERE account = ?1) AS products,
           (SELECT COUNT(*) FROM bank_accounts WHERE account = ?1)
             + (SELECT COUNT(*) FROM stripe_accounts WHERE account = ?1 AND status <> 'closed')
             AS banks`,
      )
      .bind(name)
      .first<{
        cents: number;
        latest: string | null;
        rules: number;
        products: number;
        banks: number;
      }>();
    if (!found) throw new Error(`${name} can't be read`);
    const problems = [
      // Income and expenses keep their totals, but money can't be left in a closed bank.
      ...(found.cents && ['Assets', 'Liabilities'].includes(kind(name))
        ? [`it still holds ${decimal(found.cents)}, so move that to another account`]
        : []),
      ...(found.rules ? [`${found.rules} rule(s) use it, so delete those`] : []),
      ...(found.products
        ? [`${found.products} Stripe product(s) use it, so give them another account`]
        : []),
      ...(found.banks ? [`${found.banks} bank account(s) are imported into it`] : []),
    ];
    if (problems.length) throw new Error(`${name} can't be closed yet: ${problems.join('; ')}`);

    // A transaction can be dated ahead, and none can come after the closing day.
    const today = localDate(new Date(), env.TIMEZONE);
    const closedOn = found.latest && found.latest > today ? found.latest : today;
    await db.batch([
      db.prepare('UPDATE accounts SET closed_on = ? WHERE name = ?').bind(closedOn, name),
      logChange(db, who, 'close_account', { name, closed_on: closedOn }),
    ]);
    return closedOn;
  });
}

export async function reopenAccount(db: D1Database, who: string, name: string): Promise<void> {
  const { closed_on } = await requireAccount(db, name);
  if (!closed_on) throw new Error(`${name} is already open`);
  await db.batch([
    db.prepare('UPDATE accounts SET closed_on = NULL WHERE name = ?').bind(name),
    logChange(db, who, 'reopen_account', { name, before: { closed_on } }),
  ]);
}

function findAccount(db: D1Database, name: string): Promise<Account | null> {
  return db
    .prepare('SELECT name, tax_category, closed_on, export_key FROM accounts WHERE name = ?')
    .bind(name)
    .first<Account>();
}

async function requireAccount(db: D1Database, name: string): Promise<Account> {
  const account = await findAccount(db, name);
  if (!account) throw new Error(`Not an account: ${name}. Use list_accounts`);
  return account;
}

function refuseImporterAccount(name: string, action: string): void {
  if (IMPORTER_ACCOUNTS.has(name)) {
    throw new Error(`${name} can't be ${action}, because imports and reports depend on it`);
  }
}

function kind(name: string): string {
  return name.split(':')[0] ?? '';
}
