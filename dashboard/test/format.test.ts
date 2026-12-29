import { expect, it } from 'vitest';
import { dashed, dollars, label, lastMonths, micros, monthName } from '@/lib/format';

it('writes money without losing a cent', () => {
  expect(['-1234.56', '0.05', '1000000.10'].map(dollars)).toEqual([
    '-$1,234.56',
    '$0.05',
    '$1,000,000.10',
  ]);
  expect(micros('1150000', 'USD')).toBe('$1.15');
  // Never guesses a currency, or a number.
  expect(micros('1150000', undefined)).toBe('1.15');
  expect(micros(undefined, 'USD')).toBe('–');
});

it('writes names the way people do', () => {
  expect(label('Expenses:StripeFees')).toBe('Stripe fees');
  expect(label('Income:Subscriptions:Pro')).toBe('Subscriptions: Pro');
  expect(dashed('1234567890')).toBe('123-456-7890');
});

it('counts months over the end of a year', () => {
  expect(lastMonths('2026-02', 4)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  expect([monthName('2026-12'), monthName('2026-01', 'long')]).toEqual(['Dec', 'January 2026']);
});
