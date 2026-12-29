import { money, parseCents } from '../../../src/ledger/values.ts';

/** "-1234.56" as "-$1,234.56". */
export function dollars(amount: string): string {
  return money(parseCents(amount));
}

/** `Expenses:StripeFees` as "Stripe fees". */
export function label(account: string): string {
  const name = account.split(':').slice(1).join(': ');
  return name.replace(/(?<=[a-z])[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
}

/** `2026-08` as "Aug", or "August 2026". */
export function monthName(month: string, style: 'short' | 'long' = 'short'): string {
  return new Intl.DateTimeFormat('en-US', {
    month: style,
    timeZone: 'UTC',
    ...(style === 'long' && { year: 'numeric' }),
  }).format(new Date(`${month}-01T00:00:00Z`));
}

/** The months up to and including this one, oldest first. */
export function lastMonths(month: string, count: number): string[] {
  const [year = 0, number = 1] = month.split('-').map(Number);
  return Array.from({ length: count }, (_, index) =>
    new Date(Date.UTC(year, number - count + index, 1)).toISOString().slice(0, 7),
  );
}

/** Google Ads counts in millionths of the account's currency. */
export function micros(value: string | number | undefined, currency: string | undefined): string {
  if (value === undefined) return '–';
  const amount = Number(value) / 1_000_000;
  // Never guesses a currency.
  if (!currency) return amount.toFixed(2);
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(amount);
}

export function count(value: string | number | undefined): string {
  return Number(value ?? 0).toLocaleString('en-US');
}

/** A Google Ads account's ID, as Google writes it. */
export function dashed(id: string): string {
  return id.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
}

/** Google's status for a campaign, ad group or ad. */
export function statusName(status: string | undefined): string {
  const names: Record<string, string> = { ENABLED: 'On', PAUSED: 'Paused', REMOVED: 'Removed' };
  return names[status ?? ''] ?? status ?? 'Unknown';
}
