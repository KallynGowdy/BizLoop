/** Reads what a change is about, and writes the change for Google. */
import type { Change } from './change-types.ts';
import type { GoogleAds, Operation, Row } from './google.ts';

/** What Google has now for the thing each change is about. */
export async function readBefore(
  google: GoogleAds,
  customerId: string,
  changes: Change[],
): Promise<Row[]> {
  return Promise.all(
    changes.map(async (item) => {
      const [row] = await google.search(customerId, currentQuery(item), 1);
      if (!row) throw new Error(`There's nothing with the ID in ${item.type}`);
      return withoutRatings(row);
    }),
  );
}

/** Drops what Google adds to an ad's text by itself, such as how well each line does. */
function withoutRatings(row: Row): Row {
  return JSON.parse(JSON.stringify(row), (key, value) =>
    key === 'assetPerformanceLabel' || key === 'policySummaryInfo' ? undefined : value,
  );
}

function currentQuery(item: Change): string {
  switch (item.type) {
    case 'create_search_ad':
    case 'add_keywords':
    case 'set_ad_group_status':
      return `SELECT ad_group.id, ad_group.name, ad_group.status, campaign.name
        FROM ad_group WHERE ad_group.id = ${item.ad_group_id}`;
    case 'update_search_ad':
      return `SELECT ad_group_ad.ad.id, ad_group_ad.ad.type, ad_group_ad.ad.final_urls,
        ad_group_ad.ad.responsive_search_ad.headlines,
        ad_group_ad.ad.responsive_search_ad.descriptions,
        ad_group_ad.ad.responsive_search_ad.path1,
        ad_group_ad.ad.responsive_search_ad.path2,
        ad_group_ad.status, ad_group.name, campaign.name
        FROM ad_group_ad WHERE ad_group_ad.ad.id = ${item.ad_id}`;
    case 'set_ad_status':
      return `SELECT ad_group_ad.ad.id, ad_group_ad.status, ad_group.name, campaign.name
        FROM ad_group_ad WHERE ad_group_ad.ad.id = ${item.ad_id}
        AND ad_group.id = ${item.ad_group_id}`;
    case 'set_campaign_status':
    case 'set_daily_budget':
      return `SELECT campaign.id, campaign.name, campaign.status,
        campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.period,
        campaign_budget.explicitly_shared, campaign_budget.reference_count,
        customer.currency_code
        FROM campaign WHERE campaign.id = ${item.campaign_id}`;
  }
}

export function toOperations(
  customerId: string,
  item: Change,
  before: Row,
  maxDailyBudget: number,
): Operation[] {
  const customer = `customers/${customerId}`;
  switch (item.type) {
    case 'create_search_ad':
      if (item.path2 && !item.path1) throw new Error('path2 needs path1');
      return [
        {
          adGroupAdOperation: {
            create: {
              adGroup: `${customer}/adGroups/${item.ad_group_id}`,
              status: 'PAUSED',
              ad: { finalUrls: item.final_urls, responsiveSearchAd: searchAd(item) },
            },
          },
        },
      ];
    case 'update_search_ad': {
      const responsiveSearchAd = searchAd(item);
      const fields = [
        ...(item.final_urls ? ['finalUrls'] : []),
        ...Object.keys(responsiveSearchAd).map((name) => `responsiveSearchAd.${name}`),
      ];
      if (!fields.length) throw new Error('update_search_ad has nothing to change');
      return [
        {
          adOperation: {
            updateMask: fields.join(','),
            update: {
              resourceName: `${customer}/ads/${item.ad_id}`,
              ...(item.final_urls && { finalUrls: item.final_urls }),
              responsiveSearchAd,
            },
          },
        },
      ];
    }
    case 'set_ad_status':
      return [
        setStatus(
          'adGroupAdOperation',
          `${customer}/adGroupAds/${item.ad_group_id}~${item.ad_id}`,
          item.status,
        ),
      ];
    case 'set_ad_group_status':
      return [
        setStatus('adGroupOperation', `${customer}/adGroups/${item.ad_group_id}`, item.status),
      ];
    case 'set_campaign_status':
      return [
        setStatus('campaignOperation', `${customer}/campaigns/${item.campaign_id}`, item.status),
      ];
    case 'set_daily_budget': {
      if (!(item.amount <= maxDailyBudget)) {
        throw new Error(
          `${item.amount} a day is over the limit of ${maxDailyBudget}. A person can raise ` +
            'MAX_DAILY_BUDGET in the settings in businesses.json',
        );
      }
      const budget = before.campaignBudget as { resourceName: string; period?: string };
      if (budget.period !== 'DAILY') throw new Error("This campaign's budget isn't a daily one");
      return [
        {
          campaignBudgetOperation: {
            updateMask: 'amountMicros',
            update: {
              resourceName: budget.resourceName,
              // A millionth of the currency. Goes through cents, so it's always exact.
              amountMicros: String(Math.round(item.amount * 100) * 10_000),
            },
          },
        },
      ];
    }
    case 'add_keywords':
      return item.keywords.map(({ text, match }) => ({
        adGroupCriterionOperation: {
          create: {
            adGroup: `${customer}/adGroups/${item.ad_group_id}`,
            keyword: { text, matchType: match },
            ...(item.negative ? { negative: true } : { status: 'ENABLED' }),
          },
        },
      }));
  }
}

function setStatus(operation: string, resourceName: string, value: string): Operation {
  return { [operation]: { updateMask: 'status', update: { resourceName, status: value } } };
}

function searchAd(item: Extract<Change, { type: 'create_search_ad' | 'update_search_ad' }>) {
  const assets = (list: NonNullable<typeof item.headlines>) =>
    list.map(({ text, pinned }) => ({ text, ...(pinned && { pinnedField: pinned }) }));
  return {
    ...(item.headlines && { headlines: assets(item.headlines) }),
    ...(item.descriptions && { descriptions: assets(item.descriptions) }),
    ...(item.path1 !== undefined && { path1: item.path1 }),
    ...(item.path2 !== undefined && { path2: item.path2 }),
  };
}
