import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { getRouteApi, useNavigate } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { type Column, DataTable } from '@/components/data-table';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOptGroup,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { type Account, callTool, meQuery, type Transaction, toolQuery } from '@/lib/api';
import { dollars, label } from '@/lib/format';
import { cn } from '@/lib/utils';
import { money, parseCents } from '../../../src/ledger/values.ts';

/** The filters, which are part of the address so that a view can be saved or sent. */
export interface Filters {
  from?: string;
  to?: string;
  account?: string;
  text?: string;
  review?: boolean;
}

const route = getRouteApi('/transactions');
const KINDS = ['Income', 'Expenses', 'Assets', 'Liabilities', 'Equity'];
const NONE: Account[] = [];

export function Transactions() {
  const { access } = useSuspenseQuery(meQuery).data;
  const { review, ...filters } = route.useSearch();
  const navigate = useNavigate();
  const key = JSON.stringify([filters, review]);
  const [shown, setShown] = useState({ key, limit: 50 });
  const limit = shown.key === key ? shown.limit : 50;
  const accounts = useQuery(toolQuery<Account[]>('list_accounts')).data ?? NONE;
  const found = useQuery({
    ...toolQuery<{ transactions: Transaction[]; more: boolean }>('list_transactions', {
      ...filters,
      ...(review && { needs_review: true }),
      limit,
    }),
    // Keeps the table still while a filter changes.
    placeholderData: keepPreviousData,
  });
  const change = (changed: Filters) => {
    const all = Object.entries({ ...filters, review, ...changed });
    const search: Filters = Object.fromEntries(all.filter(([, value]) => value));
    return navigate({ to: '/transactions', search, replace: true });
  };

  const canChange = access.ledger === 'write';
  const columns = useMemo(() => makeColumns(accounts, canChange), [accounts, canChange]);
  return (
    <div className="space-y-6">
      <PageTitle about="Newest first. Money coming in is positive.">Transactions</PageTitle>
      <div className="flex flex-wrap items-end gap-3">
        <Labeled name="From">
          <Input
            type="date"
            value={filters.from ?? ''}
            onChange={(event) => change({ from: event.target.value })}
          />
        </Labeled>
        <Labeled name="To">
          <Input
            type="date"
            value={filters.to ?? ''}
            onChange={(event) => change({ to: event.target.value })}
          />
        </Labeled>
        <Labeled name="Account">
          <AccountSelect
            accounts={accounts}
            value={filters.account ?? ''}
            empty="All accounts"
            onChange={(account) => change({ account })}
          />
        </Labeled>
        <Labeled name="Payee or description">
          <Search value={filters.text ?? ''} onChange={(text) => change({ text })} />
        </Labeled>
        <Button
          variant={review ? 'default' : 'outline'}
          aria-pressed={Boolean(review)}
          onClick={() => change({ review: !review })}
        >
          Only to review
        </Button>
      </div>
      <Card className="py-2">
        <CardContent className={cn('px-4', found.isPlaceholderData && 'opacity-60')}>
          {found.error ? (
            <Problem error={found.error} />
          ) : !found.data ? (
            <Loading rows={8} />
          ) : found.data.transactions.length ? (
            <DataTable
              columns={columns}
              data={found.data.transactions}
              numbers={['amount']}
              rowId={(row) => row.id}
            />
          ) : (
            <Empty>{review ? 'Nothing to review' : 'No transactions match'}</Empty>
          )}
        </CardContent>
      </Card>
      {found.data?.more &&
        (limit < 200 ? (
          <Button variant="outline" onClick={() => setShown({ key, limit: limit + 50 })}>
            Show more
          </Button>
        ) : (
          <p className="text-sm text-muted-foreground">
            These are the first 200. Choose dates to see others.
          </p>
        ))}
    </div>
  );
}

/** The side that's a bank, card or other balance, and where the money came from or went. */
function sides({ postings }: Transaction) {
  const at = Math.max(
    0,
    postings.findIndex((posting) => /^(Assets|Liabilities):/.test(posting.account)),
  );
  return { main: postings[at], others: postings.filter((_, index) => index !== at) };
}

function makeColumns(accounts: Account[], canChange: boolean): Column<Transaction>[] {
  return [
    { id: 'date', header: 'Date', accessorFn: (row) => row.date },
    {
      id: 'payee',
      header: 'Payee',
      accessorFn: (row) => row.payee || row.description,
      cell: ({ row: { original: row } }) => (
        <div className="max-w-80 whitespace-normal">
          <div className="font-medium break-words">{row.payee || row.description}</div>
          {row.payee && row.description && (
            <div className="text-xs break-words text-muted-foreground">{row.description}</div>
          )}
        </div>
      ),
    },
    {
      id: 'account',
      header: 'Account',
      enableSorting: false,
      cell: ({ row: { original: row } }) => {
        if (row.needs_review && canChange && row.postings.length === 2) {
          return <Review key={row.id} transaction={row} accounts={accounts} />;
        }
        return (
          <div className="space-y-1 whitespace-normal">
            {sides(row).others.map((posting, index) => (
              <div key={`${posting.account} ${index}`}>
                {label(posting.account)}
                {row.postings.length > 2 && (
                  <span className="text-muted-foreground">
                    {/* Turned around, so that these add up to the amount. */}{' '}
                    {money(0 - parseCents(posting.amount))}
                  </span>
                )}
              </div>
            ))}
            {row.needs_review && <Badge variant="outline">Needs review</Badge>}
            {row.needs_review && row.review && (
              <div className="max-w-80 text-xs text-muted-foreground">{row.review}</div>
            )}
          </div>
        );
      },
    },
    {
      id: 'main',
      header: 'Through',
      enableSorting: false,
      cell: ({ row }) => label(sides(row.original).main?.account ?? ''),
    },
    {
      id: 'amount',
      header: 'Amount',
      accessorFn: (row) => parseCents(sides(row).main?.amount ?? '0'),
      cell: ({ row }) => dollars(sides(row.original).main?.amount ?? '0'),
    },
  ];
}

/** Confirms the account an import guessed, or picks another. */
function Review({ transaction, accounts }: { transaction: Transaction; accounts: Account[] }) {
  const { main, others } = sides(transaction);
  const [account, setAccount] = useState(others[0]?.account ?? '');
  // It has to go somewhere before it counts as reviewed.
  const unclear = account.endsWith(':Uncategorized');
  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      callTool('categorize_transactions', { items: [{ id: transaction.id, account }] }),
    onSuccess: () => queries.invalidateQueries({ queryKey: ['tool'] }),
  });
  return (
    <div className="space-y-1">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          save.mutate();
        }}
      >
        <AccountSelect
          accounts={accounts.filter((item) => item.name !== main?.account)}
          value={account}
          onChange={setAccount}
          name={`Account for ${transaction.payee || transaction.description}`}
          small
        />
        <Button type="submit" size="sm" disabled={unclear || save.isPending}>
          {save.isPending ? 'Saving' : 'Confirm'}
        </Button>
      </form>
      {transaction.review && (
        <div className="max-w-80 text-xs whitespace-normal text-muted-foreground">
          {transaction.review}
        </div>
      )}
      {save.error && (
        <div role="alert" className="max-w-80 text-xs whitespace-normal text-destructive">
          {save.error.message}
        </div>
      )}
    </div>
  );
}

function AccountSelect({
  accounts,
  value,
  onChange,
  empty,
  name,
  small,
}: {
  accounts: Account[];
  value: string;
  onChange: (account: string) => void;
  empty?: string;
  name?: string;
  small?: boolean;
}) {
  // Closed ones can be looked at, but nothing new can go there.
  const open = accounts.filter((account) => empty || !account.closed_on || account.name === value);
  return (
    <NativeSelect
      size={small ? 'sm' : 'default'}
      className="max-w-56"
      aria-label={name}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {empty && <NativeSelectOption value="">{empty}</NativeSelectOption>}
      {KINDS.map((kind) => (
        <NativeSelectOptGroup key={kind} label={kind}>
          {open
            .filter((account) => account.name.startsWith(`${kind}:`))
            .map((account) => (
              <NativeSelectOption key={account.name} value={account.name}>
                {label(account.name)}
              </NativeSelectOption>
            ))}
        </NativeSelectOptGroup>
      ))}
    </NativeSelect>
  );
}

/** Waits until typing stops, so it doesn't search for every letter. */
function Search({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => onChange(text), 300);
    return () => clearTimeout(timer);
  });
  return (
    <Input
      type="search"
      className="w-48"
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
}

function Labeled({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is one of the children
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">{name}</span>
      {children}
    </label>
  );
}
