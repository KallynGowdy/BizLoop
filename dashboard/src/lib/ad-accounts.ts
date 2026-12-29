import { queryOptions } from '@tanstack/react-query';
import { toolQuery } from '@/lib/api';
import { dashed } from '@/lib/format';

interface AdAccounts {
  direct: string[];
  under_manager?: {
    customerClient: { id: string; descriptiveName?: string; manager?: boolean; status?: string };
  }[];
}

/** The ad accounts that have campaigns, with their names if Google gives them. */
export const adAccountsQuery = queryOptions({
  ...toolQuery<AdAccounts>('list_ad_accounts'),
  select: (data) => {
    const found = new Map<string, string>();
    for (const { customerClient: client } of data.under_manager ?? []) {
      // Campaigns are in the accounts under a manager, and not in the manager itself.
      // One that's closed can't be asked.
      if (client.manager || (client.status ?? 'ENABLED') !== 'ENABLED') continue;
      found.set(client.id, client.descriptiveName || dashed(client.id));
    }
    if (!found.size) for (const id of data.direct) found.set(id, dashed(id));
    return [...found].map(([id, name]) => ({ id, name }));
  },
});
