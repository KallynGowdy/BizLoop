/** What the dashboard also uses, so nothing here needs a Worker. */

export const UNCATEGORIZED_INCOME = 'Income:Uncategorized';
export const UNCATEGORIZED_EXPENSES = 'Expenses:Uncategorized';
/** Where imports put what they have no account for. */
export const UNCATEGORIZED: readonly string[] = [UNCATEGORIZED_INCOME, UNCATEGORIZED_EXPENSES];

/** Whether a bank's or card's export can be added to an account. */
export function takesExports(account: { name: string; closed_on: string | null }): boolean {
  return !account.closed_on && /^(Assets:Bank|Liabilities):/.test(account.name);
}

/** What adding an export would do. Amounts are like "12.34". */
export interface ExportCheck {
  rows: number;
  from: string;
  to: string;
  money_in: string;
  money_out: string;
  /** How many would be added, and the first few of them. */
  new: number;
  examples: { date: string; description: string; amount: string }[];
  /** How many are in the ledger already. */
  known: number;
  /** How many are from before the books start, so they're left out. */
  too_early: number;
  start_date: string;
}
