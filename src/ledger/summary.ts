/** Totals for any question the reports don't answer, added up by the database. */
import { decimal } from './values.ts';

// A bank export has no payee, so its description stands in.
const GROUPS = {
  account: 'p.account',
  payee: `COALESCE(NULLIF(t.payee, ''), t.narration)`,
  month: 'substr(t.date, 1, 7)',
};
export type Group = keyof typeof GROUPS;

export interface Question {
  account: string;
  group_by: Group[];
  from?: string | undefined;
  to?: string | undefined;
  text?: string | undefined;
  limit: number;
}

interface Totals {
  cents: number;
  transactions: number;
  to_review: number;
}

export async function summarize(db: D1Database, question: Question) {
  const { account, from, to, text, limit } = question;
  const groups = [...new Set(question.group_by)];
  const source = `FROM postings p JOIN transactions t ON t.id = p.transaction_id
    WHERE (p.account = ?1 OR substr(p.account, 1, length(?1) + 1) = ?1 || ':')
      AND t.date >= ?2 AND t.date <= ?3
      AND instr(lower(t.payee || ' ' || t.narration), lower(?4)) > 0`;
  const values = [account, from ?? '0000-00-00', to ?? '9999-99-99', text ?? ''];
  const totals = `COALESCE(SUM(p.cents), 0) AS cents, COUNT(DISTINCT t.id) AS transactions,
    COUNT(DISTINCT CASE WHEN t.needs_review THEN t.id END) AS to_review`;
  const order = [...(groups.includes('month') ? ['month'] : []), 'ABS(SUM(p.cents)) DESC'];

  const [total, rows] = await db.batch<Totals & Partial<Record<Group, string>>>([
    db.prepare(`SELECT ${totals} ${source}`).bind(...values),
    db
      .prepare(
        `SELECT ${groups.map((group) => `${GROUPS[group]} AS "${group}"`).join(', ')}, ${totals}
         ${source} GROUP BY ${groups.map((group) => GROUPS[group]).join(', ')}
         ORDER BY ${[...order, ...groups].join(', ')} LIMIT ?5`,
      )
      .bind(...values, limit + 1),
  ]);
  const present = ({ cents, ...rest }: Totals) => ({ ...rest, amount: decimal(cents) });
  const found = rows?.results ?? [];
  return {
    // Covers every group, even ones past the limit.
    total: present(total?.results[0] ?? { cents: 0, transactions: 0, to_review: 0 }),
    groups: found.slice(0, limit).map(present),
    more: found.length > limit,
  };
}
