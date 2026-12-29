/**
 * Adds a bank's CSV export. The dashboard sends it, and not a tool, so that the file goes
 * straight into the ledger instead of being copied out by a model.
 */
import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import {
  findMissing,
  identify,
  importExports,
  parseExport,
  type Row,
  saveRows,
} from './exports.ts';
import { withLock } from './import.ts';
import { type ExportCheck, takesExports } from './shared.ts';
import { decimal, sum } from './values.ts';

const MAX_BYTES = 5_000_000;
const EXAMPLES = 5;

/** With `save`, adds the export. Without it, only says what that would do. */
export async function upload(request: Request, env: Env, who: string): Promise<Response> {
  // Checked before the file is read, so a huge one isn't held in memory.
  const size = Number(request.headers.get('Content-Length') ?? Number.NaN);
  if (!(size <= MAX_BYTES)) return new Response('That file is too big', { status: 413 });
  try {
    const form = await request.formData();
    const file = form.get('file');
    const account = form.get('account');
    if (!(file instanceof File) || typeof account !== 'string') {
      throw new Error('Choose an account and a file');
    }
    await requireBankAccount(env.DB, account);
    const csv = await file.text();
    const rows = parseExport(csv);
    if (form.get('save') !== 'yes') return Response.json(await check(env, account, rows));

    const name = `exports/${new Date().toISOString()}-${file.name.replace(/[^\w.-]/g, '_')}`;
    await env.FILES.put(name, csv);
    const added = await withLock(env.DB, async () => {
      await env.DB.batch([
        ...saveRows(env.DB, await identify(env.DB, account, rows)),
        logChange(env.DB, who, 'upload_export', { name, account, rows: rows.length }),
      ]);
      return importExports(env.DB, env.START_DATE);
    });
    return Response.json({ added });
  } catch (error) {
    return new Response(error instanceof Error ? error.message : 'Something went wrong', {
      status: 400,
    });
  }
}

/** Imported transactions can't be deleted, so a wrong file or account has to be seen first. */
async function check(env: Env, account: string, rows: Row[]): Promise<ExportCheck> {
  const given = await identify(env.DB, account, rows);
  const ids = new Set(given.map((row) => row.key));
  const missing = (await findMissing(env.DB, account, env.START_DATE, given)).filter((row) =>
    ids.has(row.key),
  );
  const early = rows.filter((row) => row.date < env.START_DATE).length;
  const dates = rows.map((row) => row.date).sort();
  const total = (chosen: Row[]) => decimal(sum(chosen.map((row) => row.cents)));
  return {
    rows: rows.length,
    from: dates[0] ?? '',
    to: dates.at(-1) ?? '',
    money_in: total(rows.filter((row) => row.cents > 0)),
    money_out: total(rows.filter((row) => row.cents < 0)),
    new: missing.length,
    examples: missing
      .slice(0, EXAMPLES)
      .map(({ date, description, cents }) => ({ date, description, amount: decimal(cents) })),
    known: rows.length - early - missing.length,
    too_early: early,
    start_date: env.START_DATE,
  };
}

async function requireBankAccount(db: D1Database, name: string): Promise<void> {
  const account = await db
    .prepare('SELECT name, closed_on FROM accounts WHERE name = ?')
    .bind(name)
    .first<{ name: string; closed_on: string | null }>();
  if (!account || !takesExports(account)) throw new Error('Choose a bank or card that is open');
}
