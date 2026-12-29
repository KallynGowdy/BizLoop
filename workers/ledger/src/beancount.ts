/**
 * Writes the whole ledger as one Beancount file. It's the backup, and the way out: any
 * Beancount tool can read it without this project.
 */
import { findTransactions } from './books.ts';
import type { Env } from './env.ts';
import { decimal } from './values.ts';

export async function exportBeancount(env: Env): Promise<string> {
  const { results: accounts } = await env.DB.prepare(
    'SELECT name, tax_category, closed_on FROM accounts ORDER BY name',
  ).all<{ name: string; tax_category: string | null; closed_on: string | null }>();
  const transactions = (await findTransactions(env.DB, {})).reverse();
  const first = transactions[0]?.date ?? env.START_DATE;
  const opened = first < env.START_DATE ? first : env.START_DATE;
  const parts = [
    `option "title" ${quote(env.BOOKS_TITLE)}\noption "operating_currency" "USD"\n`,
    accounts
      .map(
        ({ name, tax_category, closed_on }) =>
          `${opened} open ${name} USD\n${metadata({ tax_category }, '  ')}${
            closed_on ? `${closed_on} close ${name}\n` : ''
          }`,
      )
      .join(''),
    ...transactions.map(
      (t) =>
        `${t.date} ${t.needs_review ? '!' : '*'} ${quote(t.payee)} ${quote(t.narration)}\n` +
        metadata({ id: t.id, import_id: t.import_id, review: t.review, ...t.meta }, '  ') +
        t.postings
          .map(
            ({ account, cents, service_start, service_end }) =>
              `  ${account}  ${decimal(cents)} USD\n` +
              (service_start && service_end
                ? `    service_start: ${service_start}\n    service_end: ${service_end}\n`
                : ''),
          )
          .join(''),
    ),
  ];
  return parts.join('\n');
}

function metadata(values: Record<string, string | null>, indent: string): string {
  return Object.entries(values)
    .filter(([, value]) => value !== null)
    .map(([key, value]) => `${indent}${key}: ${quote(value as string)}\n`)
    .join('');
}

function quote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s+/g, ' ')}"`;
}
