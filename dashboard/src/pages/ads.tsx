import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type Column, DataTable } from '@/components/data-table';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { meQuery, toolQuery } from '@/lib/api';
import { count, micros } from '@/lib/format';
import { cn } from '@/lib/utils';
import { addDays } from '../../../src/ledger/values.ts';

interface AdAccounts {
  direct: string[];
  under_manager?: {
    customerClient: { id: string; descriptiveName?: string; manager?: boolean; status?: string };
  }[];
}

interface Campaign {
  campaign: { id: string; name: string; status: string };
  campaignBudget?: { amountMicros?: string };
  customer: { currencyCode: string };
  metrics: {
    costMicros?: string;
    impressions?: string;
    clicks?: string;
    conversions?: number;
  };
}

interface Draft {
  id: number;
  summary: string;
  status: string;
  created_at: string;
  created_by: string;
}

const PERIODS = [7, 30, 90];
const STATUS: Record<string, string> = { ENABLED: 'On', PAUSED: 'Paused', REMOVED: 'Removed' };
const COLUMNS: Column<Campaign>[] = [
  { id: 'name', header: 'Campaign', accessorFn: (row) => row.campaign.name },
  {
    id: 'status',
    header: 'Status',
    accessorFn: (row) => STATUS[row.campaign.status] ?? row.campaign.status,
    cell: ({ row: { original: row } }) => (
      <Badge variant={row.campaign.status === 'ENABLED' ? 'default' : 'outline'}>
        {STATUS[row.campaign.status] ?? row.campaign.status}
      </Badge>
    ),
  },
  {
    id: 'budget',
    header: 'Daily budget',
    accessorFn: (row) => Number(row.campaignBudget?.amountMicros ?? 0),
    cell: ({ row: { original: row } }) =>
      micros(row.campaignBudget?.amountMicros, row.customer.currencyCode),
  },
  {
    id: 'cost',
    header: 'Cost',
    accessorFn: (row) => Number(row.metrics.costMicros ?? 0),
    cell: ({ row: { original: row } }) =>
      micros(row.metrics.costMicros ?? 0, row.customer.currencyCode),
  },
  {
    id: 'impressions',
    header: 'Impressions',
    accessorFn: (row) => Number(row.metrics.impressions ?? 0),
    cell: ({ row }) => count(row.original.metrics.impressions),
  },
  {
    id: 'clicks',
    header: 'Clicks',
    accessorFn: (row) => Number(row.metrics.clicks ?? 0),
    cell: ({ row }) => count(row.original.metrics.clicks),
  },
  {
    id: 'conversions',
    header: 'Conversions',
    accessorFn: (row) => Number(row.metrics.conversions ?? 0),
    cell: ({ row }) => count(row.original.metrics.conversions),
  },
];

export function Ads() {
  const { today } = useSuspenseQuery(meQuery).data;
  const [days, setDays] = useState(30);
  const [chosen, setChosen] = useState('');
  const accounts = useQuery(toolQuery<AdAccounts>('list_ad_accounts'));
  const choices = adAccounts(accounts.data);
  const customer = chosen || choices[0]?.id;
  // Today isn't over, so it's left out.
  const period = { from: addDays(today, -days), to: addDays(today, -1) };
  const campaigns = useQuery({
    ...toolQuery<Campaign[]>('campaign_performance', { customer_id: customer, ...period }),
    enabled: Boolean(customer),
    placeholderData: keepPreviousData,
  });
  const error = accounts.error ?? campaigns.error;

  return (
    <div className="space-y-6">
      <PageTitle about={`${period.from} to ${period.to}`}>Google Ads</PageTitle>
      <div className="flex flex-wrap gap-3">
        <NativeSelect
          aria-label="Period"
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {PERIODS.map((period) => (
            <NativeSelectOption key={period} value={period}>
              Last {period} days
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {choices.length > 1 && (
          <NativeSelect
            aria-label="Ad account"
            value={customer}
            onChange={(event) => setChosen(event.target.value)}
          >
            {choices.map(({ id, name }) => (
              <NativeSelectOption key={id} value={id}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Campaigns</CardTitle>
        </CardHeader>
        <CardContent className={cn(campaigns.isPlaceholderData && 'opacity-60')}>
          {error ? (
            <Problem error={error} />
          ) : accounts.data && !customer ? (
            <Empty>This sign-in can't reach any ad accounts</Empty>
          ) : !campaigns.data ? (
            <Loading rows={5} />
          ) : campaigns.data.length ? (
            <DataTable
              columns={COLUMNS}
              data={campaigns.data}
              numbers={['budget', 'cost', 'impressions', 'clicks', 'conversions']}
              rowId={(row) => row.campaign.id}
            />
          ) : (
            <Empty>No campaigns ran in this period</Empty>
          )}
        </CardContent>
      </Card>
      <Drafts />
    </div>
  );
}

function adAccounts(data: AdAccounts | undefined): { id: string; name: string }[] {
  const found = new Map<string, string>();
  for (const { customerClient: client } of data?.under_manager ?? []) {
    // Campaigns are in the accounts under a manager, and not in the manager itself.
    // One that's closed can't be asked.
    if (client.manager || (client.status ?? 'ENABLED') !== 'ENABLED') continue;
    found.set(client.id, client.descriptiveName || dashed(client.id));
  }
  if (!found.size) for (const id of data?.direct ?? []) found.set(id, dashed(id));
  return [...found].map(([id, name]) => ({ id, name }));
}

function dashed(id: string): string {
  return id.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
}

function Drafts() {
  const drafts = useQuery(toolQuery<Draft[]>('list_ad_drafts'));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Drafts</CardTitle>
        <CardDescription>
          Changes that haven't been published. Ask Claude to show, publish or discard one.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {drafts.error ? (
          <Problem error={drafts.error} />
        ) : !drafts.data ? (
          <Loading rows={2} />
        ) : drafts.data.length ? (
          <ul className="divide-y">
            {drafts.data.map((draft) => (
              <li key={draft.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                <div>
                  <div className="font-medium">{draft.summary}</div>
                  <div className="text-muted-foreground">
                    Draft {draft.id}, by {draft.created_by} on{' '}
                    {new Date(draft.created_at).toLocaleDateString()}
                  </div>
                </div>
                {draft.status !== 'draft' && <Badge variant="destructive">{draft.status}</Badge>}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No drafts</Empty>
        )}
      </CardContent>
    </Card>
  );
}
