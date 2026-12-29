import { keepPreviousData, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { type Column, DataTable } from '@/components/data-table';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { adAccountsQuery } from '@/lib/ad-accounts';
import { meQuery, toolQuery } from '@/lib/api';
import { count, micros, statusName } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Drafts } from '@/pages/drafts';
import { Goals } from '@/pages/goals';
import { addDays } from '../../../src/ledger/values.ts';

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

const PERIODS = [7, 30, 90];
const COLUMNS: Column<Campaign>[] = [
  { id: 'name', header: 'Campaign', accessorFn: (row) => row.campaign.name },
  {
    id: 'status',
    header: 'Status',
    accessorFn: (row) => statusName(row.campaign.status),
    cell: ({ row: { original: row } }) => (
      <Badge variant={row.campaign.status === 'ENABLED' ? 'default' : 'outline'}>
        {statusName(row.campaign.status)}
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
  const accounts = useQuery(adAccountsQuery);
  const choices = accounts.data ?? [];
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
      <PageTitle>Google Ads</PageTitle>
      <Goals />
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
          <CardDescription>
            {period.from} to {period.to}
          </CardDescription>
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
