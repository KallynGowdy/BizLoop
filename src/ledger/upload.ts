/**
 * The page for adding a bank's CSV export. It's a page and not a tool so that the file
 * goes straight into the ledger, instead of being copied out by a model.
 */
import { logChange } from '../changes.ts';
import type { Env } from '../env.ts';
import { escapeHtml, page } from '../page.ts';
import { importExports, parseExport, saveRows } from './exports.ts';
import { withLock } from './import.ts';

const MAX_BYTES = 5_000_000;

export async function uploadPage(env: Env): Promise<Response> {
  return show(env, '');
}

export async function upload(request: Request, env: Env, who: string): Promise<Response> {
  // Checked before the file is read, so a huge one isn't held in memory.
  const size = Number(request.headers.get('Content-Length') ?? Number.NaN);
  if (!(size <= MAX_BYTES)) return show(env, 'That file is too big.', 413);
  const form = await request.formData();
  const file = form.get('file');
  const account = form.get('account');
  if (!(file instanceof File) || typeof account !== 'string') {
    return show(env, 'Choose an account and a file.', 400);
  }
  try {
    const csv = await file.text();
    const rows = parseExport(csv);
    if (!(await accounts(env.DB)).includes(account)) throw new Error('Choose an account');
    const name = `exports/${new Date().toISOString()}-${file.name.replace(/[^\w.-]/g, '_')}`;
    await env.FILES.put(name, csv);
    const added = await withLock(env.DB, async () => {
      await env.DB.batch([
        ...(await saveRows(env.DB, account, rows)),
        logChange(env.DB, who, 'upload_export', { name, account, rows: rows.length }),
      ]);
      return importExports(env.DB, env.START_DATE);
    });
    return show(env, `Read ${rows.length} rows and added ${added} that were missing.`);
  } catch (error) {
    return show(env, error instanceof Error ? error.message : 'Something went wrong', 400);
  }
}

async function accounts(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT name FROM accounts
       WHERE closed_on IS NULL AND (name LIKE 'Assets:Bank:%' OR name LIKE 'Liabilities:%')
       ORDER BY name`,
    )
    .all<{ name: string }>();
  return results.map((row) => row.name);
}

async function show(env: Env, message: string, status = 200): Promise<Response> {
  const options = (await accounts(env.DB)).map((name) => `<option>${escapeHtml(name)}</option>`);
  return page(
    `Add a bank export to ${env.BUSINESS}`,
    `<p>Export some days you've already added too, so there's no gap. Transactions that are already in the ledger aren't added again.</p>
${message && `<p role="status"><strong>${escapeHtml(message)}</strong></p>`}
<form method="post" enctype="multipart/form-data">
  <label>Account <select name="account" required>${options.join('')}</select></label>
  <label>CSV file <input type="file" name="file" accept=".csv,text/csv" required></label>
  <button>Add</button>
</form>`,
    status,
  );
}
