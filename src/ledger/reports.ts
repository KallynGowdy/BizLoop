/** Reports worked out from the ledger alone, as Markdown. */
import {
  OWNER_PUT_IN,
  OWNER_TOOK_OUT,
  REFUNDS,
  SUSPENSE,
  type Totals,
  totalsBetween,
  UNCATEGORIZED_EXPENSES,
  UNCATEGORIZED_INCOME,
} from './books.ts';
import { addDays, daysBetween, money, sum } from './values.ts';

const NO_CATEGORY = 'No tax category';

/** `month` is like 2026-08. */
export async function monthlyReport(db: D1Database, month: string): Promise<string> {
  const start = `${month}-01`;
  const end = monthEnd(start);
  const lastEnd = addDays(start, -1);
  const [thisMonth, lastMonth, thisYear, toDate, latest, review, undelivered] = await Promise.all([
    totalsBetween(db, start, end),
    totalsBetween(db, `${lastEnd.slice(0, 7)}-01`, lastEnd),
    totalsBetween(db, `${month.slice(0, 4)}-01-01`, end),
    totalsBetween(db, null, end),
    db.prepare('SELECT MAX(date) AS date FROM transactions').first<string>('date'),
    countToReview(db, start, end),
    notDelivered(db, end),
  ]);
  if (!latest) return 'The ledger is empty.';
  const periods = [thisMonth, lastMonth, thisYear];
  const headings = ['', 'This month', 'Last month', 'This year'];
  return [
    `# ${month}`,
    ...(latest < end ? [`So far, up to ${latest}, the latest transaction.`] : []),
    ...(review ? [`**${review} transaction(s) this month still need review.**`] : []),
    '## Profit',
    table(headings, profitRows(periods)),
    "Sales count in full on the day they're paid.",
    '## Assets and equity',
    balanceSheet(toDate, end),
    '## Your own money',
    table(headings, ownerRows(periods)),
    ...(undelivered
      ? [
          '## Paid for, but not delivered yet',
          `**${money(undelivered)}** of what customers have paid is for time after this month. ` +
            'This is an estimate, by days, and leaves out refunds.',
        ]
      : []),
  ].join('\n\n');
}

export async function taxReport(db: D1Database, year: string): Promise<string> {
  const [start, end] = [`${year}-01-01`, `${year}-12-31`];
  const [totals, toDate, review, { results: accounts }] = await Promise.all([
    totalsBetween(db, start, end),
    totalsBetween(db, null, end),
    countToReview(db, start, end),
    db
      .prepare('SELECT name, tax_category FROM accounts')
      .all<{ name: string; tax_category: string | null }>(),
  ]);
  const categories = new Map(accounts.map((account) => [account.name, account.tax_category]));
  const sales = [...totals]
    .filter(([name, cents]) => name.startsWith('Income:') && name !== REFUNDS && cents)
    .map(([name, cents]) => [name, 0 - cents] as const);
  const refunds = totals.get(REFUNDS) ?? 0;
  const income = sum(sales.map(([, cents]) => cents));
  const expenses = Map.groupBy(
    [...totals].filter(([name, cents]) => name.startsWith('Expenses:') && cents),
    ([name]) => categories.get(name) ?? NO_CATEGORY,
  );
  const spent = under(totals, 'Expenses');

  const toFix = [UNCATEGORIZED_INCOME, UNCATEGORIZED_EXPENSES]
    .filter((name) => totals.get(name))
    .map((name) => `- ${money(Math.abs(totals.get(name) ?? 0))} is in ${name}.`);
  for (const [name] of expenses.get(NO_CATEGORY) ?? []) {
    if (name !== UNCATEGORIZED_EXPENSES) {
      toFix.push(`- ${name} has no tax category. Set one with open_account.`);
    }
  }
  if (toDate.get(SUSPENSE)) toFix.push(`- ${SUSPENSE} has money that nobody has identified.`);
  if (review) toFix.push(`- ${review} transaction(s) still need review.`);

  return [
    `# ${year} taxes`,
    "The lines are from Schedule C, which is for a sole proprietor or a company with one owner that's " +
      'taxed like one. Line numbers can change each year, so check them, and the categories, with ' +
      'whoever prepares your taxes.',
    ...(toFix.length ? ['## Fix before you use this', toFix.join('\n')] : []),
    '## Income',
    table(
      ['', 'Amount'],
      [
        ...sales.map(([name, cents]) => [label(name), money(cents)]),
        ['**Line 1: Gross receipts or sales**', `**${money(income)}**`],
        ['**Line 2: Returns and allowances**', `**${money(refunds)}**`],
        ['**Income after refunds**', `**${money(income - refunds)}**`],
      ],
    ),
    "Sales count on the day they're paid, before Stripe's fees. Sales tax you collected isn't included.",
    '## Expenses',
    table(
      ['Tax category', 'Account', 'Amount'],
      [
        ...[...expenses]
          .sort(([a], [b]) => lineNumber(a) - lineNumber(b) || a.localeCompare(b))
          .flatMap(([category, used]) => [
            [`**${category}**`, '', `**${money(sum(used.map(([, cents]) => cents)))}**`],
            ...used.map(([name, cents]) => ['', label(name), money(cents)]),
          ]),
        ['**Total expenses**', '', `**${money(spent)}**`],
      ],
    ),
    '## Profit',
    `**${money(income - refunds - spent)}**`,
    '## Your own money',
    table(['', 'Amount'], ownerRows([totals])),
    "This isn't income or an expense.",
    '## Assets and equity',
    balanceSheet(toDate, end),
  ].join('\n\n');
}

function profitRows(periods: Totals[]): string[][] {
  const rows: string[][] = [];
  // Income is negative in the ledger, so its sign is turned around.
  for (const [kind, sign] of [
    ['Income', -1],
    ['Expenses', 1],
  ] as const) {
    const used = new Set(
      periods.flatMap((totals) =>
        [...totals]
          .filter(([name, cents]) => name.startsWith(`${kind}:`) && cents)
          .map(([name]) => name),
      ),
    );
    for (const name of [...used].sort()) {
      rows.push([label(name), ...periods.map((t) => money(sign * (t.get(name) ?? 0)))]);
    }
    const totals = periods.map((t) => `**${money(sign * under(t, kind))}**`);
    rows.push([`**Total ${kind.toLowerCase()}**`, ...totals]);
  }
  return [...rows, ['**Profit**', ...periods.map((t) => `**${money(profit(t))}**`)]];
}

/** What the business has, owes and is worth on `end`. */
function balanceSheet(totals: Totals, end: string): string {
  const rows: string[][] = [];
  // Debts and equity are negative in the ledger, so their signs are turned around.
  for (const [title, kind, sign] of [
    ['assets', 'Assets', 1],
    ['debts', 'Liabilities', -1],
    ['equity', 'Equity', -1],
  ] as const) {
    for (const [name, cents] of totals) {
      if (name.startsWith(`${kind}:`) && cents) rows.push([label(name), money(sign * cents)]);
    }
    let total = sign * under(totals, kind);
    if (kind === 'Equity') {
      rows.push(['Profit since the start', money(profit(totals))]);
      total += profit(totals);
    }
    rows.push([`**Total ${title}**`, `**${money(total)}**`]);
  }
  return (
    `${table([`On ${end}`, 'Value'], rows)}\n\nEquity is what's left of the assets after the ` +
    "debts. It's what the books say, not what the business would sell for."
  );
}

function ownerRows(periods: Totals[]): string[][] {
  return [
    ['Put in', ...periods.map((t) => money(0 - (t.get(OWNER_PUT_IN) ?? 0)))],
    ['Taken out', ...periods.map((t) => money(t.get(OWNER_TOOK_OUT) ?? 0))],
  ];
}

function under(totals: Totals, kind: string): number {
  return sum([...totals].filter(([name]) => name.startsWith(`${kind}:`)).map(([, cents]) => cents));
}

function profit(totals: Totals): number {
  return 0 - under(totals, 'Income') - under(totals, 'Expenses');
}

/** How much of past sales pays for service after `end`. */
async function notDelivered(db: D1Database, end: string): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT p.cents, p.service_start, p.service_end FROM postings p
       JOIN transactions t ON t.id = p.transaction_id
       WHERE t.date <= ?1 AND p.service_end > ?1 AND p.service_end > p.service_start`,
    )
    .bind(end)
    .all<{ cents: number; service_start: string; service_end: string }>();
  const next = addDays(end, 1);
  return sum(
    results.map(({ cents, service_start, service_end }) => {
      const after = service_start > next ? service_start : next;
      const left = daysBetween(after, service_end);
      return Math.round((-cents * left) / daysBetween(service_start, service_end));
    }),
  );
}

async function countToReview(db: D1Database, start: string, end: string): Promise<number> {
  const count = await db
    .prepare('SELECT COUNT(*) AS n FROM transactions WHERE needs_review AND date BETWEEN ? AND ?')
    .bind(start, end)
    .first<number>('n');
  return count ?? 0;
}

function monthEnd(start: string): string {
  // No month has more than 31 days, so this lands in the next one.
  return addDays(`${addDays(start, 31).slice(0, 7)}-01`, -1);
}

function table(headings: string[], rows: string[][]): string {
  const rule = headings.map((_, index) => (index ? '---:' : '---'));
  return [headings, rule, ...rows].map((row) => `| ${row.join(' | ')} |`).join('\n');
}

/** `Income:Subscriptions:Pro` as "Subscriptions: Pro", and `Expenses:StripeFees` as "Stripe fees". */
function label(account: string): string {
  const name = account.split(':').slice(1).join(': ');
  return name.replace(/(?<=[a-z])[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
}

/** Puts line 8 before line 10, and anything without a line last. */
function lineNumber(category: string): number {
  return Number(/\d+/.exec(category.split(':')[0] ?? '')?.[0] ?? 1000);
}
