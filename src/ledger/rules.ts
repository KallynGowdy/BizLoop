/** Turns a bank transaction into a ledger transaction, picking its account by rule. */
import { type NewTransaction, UNCATEGORIZED_EXPENSES, UNCATEGORIZED_INCOME } from './books.ts';

export interface Rule {
  id: number;
  match: string;
  direction: 'in' | 'out' | null;
  account: string;
}

export async function loadRules(db: D1Database): Promise<Rule[]> {
  const { results } = await db
    .prepare('SELECT id, match, direction, account FROM rules ORDER BY position, id')
    .all<Rule>();
  return results;
}

export function chooseAccount(rules: Rule[], texts: string[], cents: number): string | undefined {
  const direction = cents > 0 ? 'in' : 'out';
  return rules.find(
    (rule) =>
      (rule.direction === null || rule.direction === direction) &&
      texts.some((text) => new RegExp(rule.match, 'i').test(text)),
  )?.account;
}

/** It needs review if no rule matches, or there's something to review. */
export function bankTransaction(
  rules: Rule[],
  found: {
    import_id: string;
    date: string;
    cents: number;
    payee: string;
    narration: string;
    account: string;
    review?: string | null;
  },
): NewTransaction {
  const { import_id, date, cents, payee, narration, account, review = null } = found;
  const chosen = chooseAccount(rules, [payee, narration], cents);
  const other = chosen ?? (cents > 0 ? UNCATEGORIZED_INCOME : UNCATEGORIZED_EXPENSES);
  return {
    date,
    payee,
    narration,
    needs_review: !chosen || review !== null,
    review,
    import_id,
    source_account: account,
    meta: {},
    postings: [
      { account, cents },
      { account: other, cents: 0 - cents },
    ],
  };
}
