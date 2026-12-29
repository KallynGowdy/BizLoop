import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheckIcon, TriangleAlertIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { type Account, type LedgerStatus, meQuery, type Summary, toolQuery } from '@/lib/api';
import { dollars, label, lastMonths, monthName } from '@/lib/format';
import type { Filters } from '@/pages/transactions';
import { money, parseCents, sum } from '../../../src/ledger/values.ts';

const CHART = {
  income: { label: 'Income', color: 'var(--chart-1)' },
  expenses: { label: 'Expenses', color: 'var(--chart-2)' },
} satisfies ChartConfig;

interface Month {
  month: string;
  income: number;
  expenses: number;
}

export function Overview() {
  const { today } = useSuspenseQuery(meQuery).data;
  const months = lastMonths(today.slice(0, 7), 12);
  const period = { from: `${months[0]}-01`, to: today };
  const income = useQuery(
    toolQuery<Summary>('summarize', { account: 'Income', group_by: ['month'], ...period }),
  );
  const expenses = useQuery(
    toolQuery<Summary>('summarize', { account: 'Expenses', group_by: ['month'], ...period }),
  );
  const error = income.error ?? expenses.error;
  const inMonth = (summary: Summary | undefined, month: string) =>
    parseCents(summary?.groups.find((group) => group.month === month)?.amount ?? '0');
  // Income is negative in the ledger, so its sign is turned around. All of this is in cents.
  const rows: Month[] = months.map((month) => ({
    month,
    income: 0 - inMonth(income.data, month),
    expenses: inMonth(expenses.data, month),
  }));

  return (
    <div className="space-y-6">
      <PageTitle about={`Up to ${today}`}>Overview</PageTitle>
      <Attention />
      {error ? (
        <Problem error={error} />
      ) : income.data && expenses.data ? (
        <>
          <Tiles rows={rows} />
          {rows.some((row) => row.income || row.expenses) && <MonthlyChart rows={rows} />}
        </>
      ) : (
        <Loading rows={6} />
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Balances />
        <BiggestExpenses period={period} />
      </div>
    </div>
  );
}

function Tiles({ rows }: { rows: Month[] }) {
  const [last, now] = rows.slice(-2) as [Month, Month];
  const tiles: [string, (row: Month) => number][] = [
    ['Profit', (row) => row.income - row.expenses],
    ['Income', (row) => row.income],
    ['Expenses', (row) => row.expenses],
  ];
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {tiles.map(([name, value]) => (
        <Card key={name} className="gap-1 py-5">
          <CardHeader className="gap-1">
            <CardDescription>{name} so far this month</CardDescription>
            <CardTitle className="text-2xl">{money(value(now))}</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            {monthName(last.month, 'long')}: {money(value(last))}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function MonthlyChart({ rows }: { rows: Month[] }) {
  // Whole dollars are only for the axis, and are never added up.
  const axis = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Income and expenses</CardTitle>
        <CardDescription>The last 12 months. This month isn't over yet.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ChartContainer config={CHART} className="aspect-auto h-64 w-full">
          <BarChart data={rows} barGap={2} maxBarSize={24} accessibilityLayer>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="month"
              tickLine={false}
              axisLine={false}
              tickFormatter={(month: string) => monthName(month)}
            />
            <YAxis
              width={56}
              tickLine={false}
              axisLine={false}
              tickFormatter={(cents: number) => axis.format(cents / 100)}
            />
            <ChartTooltip
              cursor={{ stroke: 'none' }}
              content={
                <ChartTooltipContent
                  labelFormatter={(_label, payload) =>
                    monthName(String(payload[0]?.payload.month), 'long')
                  }
                  formatter={(value, name) => (
                    <div className="flex w-full items-center gap-2">
                      <span
                        className="h-0.5 w-3"
                        style={{ background: CHART[name as keyof typeof CHART].color }}
                      />
                      <span className="font-medium tabular-nums">{money(Number(value))}</span>
                      <span className="text-muted-foreground">
                        {CHART[name as keyof typeof CHART].label}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <ChartLegend itemSorter={null} content={<ChartLegendContent />} />
            {(['income', 'expenses'] as const).map((kind) => (
              <Bar
                key={kind}
                dataKey={kind}
                fill={`var(--color-${kind})`}
                radius={[4, 4, 0, 0]}
                // It would start again from nothing each time the page is drawn.
                isAnimationActive={false}
              />
            ))}
          </BarChart>
        </ChartContainer>
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Show as a table</summary>
          <Table className="mt-2">
            <TableHeader>
              <TableRow>
                <TableHead>Month</TableHead>
                <TableHead className="text-right">Income</TableHead>
                <TableHead className="text-right">Expenses</TableHead>
                <TableHead className="text-right">Profit</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.toReversed().map((row) => (
                <TableRow key={row.month}>
                  <TableCell>{monthName(row.month, 'long')}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(row.income)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(row.expenses)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {money(row.income - row.expenses)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </details>
      </CardContent>
    </Card>
  );
}

/** What someone should look at, before they trust the numbers below it. */
function Attention() {
  const status = useQuery(toolQuery<LedgerStatus>('ledger_status'));
  if (status.error) return <Problem error={status.error} />;
  if (!status.data) return <Loading rows={1} />;
  const { transactions, attention, balances, last_import } = status.data;
  const items: [string, ReactNode][] = [
    ...(transactions.uncategorized
      ? [
          [
            'uncategorized',
            <Fix
              key="uncategorized"
              count={transactions.uncategorized}
              what="without a category"
              search={{ uncategorized: true }}
            />,
          ] as [string, ReactNode],
        ]
      : []),
    ...(transactions.to_review
      ? [
          [
            'review',
            <Fix
              key="review"
              count={transactions.to_review}
              what="to review"
              search={{ review: true }}
            />,
          ] as [string, ReactNode],
        ]
      : []),
    ...balances
      .filter((balance) => balance.matches === false)
      .map((balance): [string, ReactNode] => [
        balance.account,
        `${label(balance.account)} differs from what was reported by ${dollars(balance.difference ?? '0')}`,
      ]),
    ...(last_import?.results ?? [])
      .filter((result) => result.error)
      .map((result): [string, ReactNode] => [
        `import ${result.source}`,
        `Couldn't import from ${result.source}: ${result.error}`,
      ]),
    ...attention.map((item): [string, ReactNode] => [`item ${item.id}`, item.message]),
  ];
  const imported = last_import
    ? `Last import: ${new Date(last_import.finished_at).toLocaleString()}`
    : 'Nothing has been imported yet';
  return (
    <Card className="gap-3 py-4">
      <CardHeader className="gap-1">
        <CardTitle className="flex items-center gap-2">
          {items.length ? (
            <TriangleAlertIcon className="size-4" aria-hidden />
          ) : (
            <CircleCheckIcon className="size-4" aria-hidden />
          )}
          {items.length ? 'Needs attention' : 'Nothing needs attention'}
        </CardTitle>
        <CardDescription>{imported}</CardDescription>
      </CardHeader>
      {items.length > 0 && (
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {items.map(([key, item]) => (
              <li key={key} className="break-words">
                {item}
              </li>
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  );
}

function Fix({ count, what, search }: { count: number; what: string; search: Filters }) {
  return (
    <Link to="/transactions" search={search} className="underline underline-offset-4">
      {count} transaction{count === 1 ? '' : 's'} {what}
    </Link>
  );
}

function Balances() {
  const accounts = useQuery(toolQuery<Account[]>('list_accounts'));
  const held = (accounts.data ?? []).filter(
    (account) => /^(Assets|Liabilities):/.test(account.name) && parseCents(account.balance),
  );
  return (
    <AmountCard
      title="Balances"
      about="What the business has and owes now"
      query={accounts}
      rows={held.map((account) => {
        const owed = account.name.startsWith('Liabilities:');
        const cents = parseCents(account.balance);
        return [`${label(account.name)}${owed ? ' (owed)' : ''}`, owed ? 0 - cents : cents];
      })}
    />
  );
}

function BiggestExpenses({ period }: { period: { from: string; to: string } }) {
  const query = useQuery(
    toolQuery<Summary>('summarize', { account: 'Expenses', group_by: ['account'], ...period }),
  );
  const rows = (query.data?.groups ?? []).map((group): [string, number] => [
    label(group.account ?? ''),
    parseCents(group.amount),
  ]);
  const others = rows.slice(8);
  return (
    <AmountCard
      title="Biggest expenses"
      about="The last 12 months"
      query={query}
      rows={[
        ...rows.slice(0, 8),
        ...(others.length
          ? [['Everything else', sum(others.map(([, cents]) => cents))] as [string, number]]
          : []),
      ]}
    />
  );
}

function AmountCard({
  title,
  about,
  query,
  rows,
}: {
  title: string;
  about: string;
  query: { error: Error | null; isPending: boolean };
  rows: [string, number][];
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{about}</CardDescription>
      </CardHeader>
      <CardContent>
        {query.error ? (
          <Problem error={query.error} />
        ) : query.isPending ? (
          <Loading />
        ) : rows.length ? (
          <Table>
            <TableBody>
              {rows.map(([name, cents]) => (
                <TableRow key={name}>
                  <TableCell className="pl-0 whitespace-normal">{name}</TableCell>
                  <TableCell className="pr-0 text-right tabular-nums">{money(cents)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <Empty>Nothing yet</Empty>
        )}
      </CardContent>
    </Card>
  );
}
