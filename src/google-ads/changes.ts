/** Reads what a change is about, and writes the change for Google. */
import type { Bidding, Change } from './change-types.ts';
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
      return {
        ...withoutRatings(row),
        ...('location_ids' in item && {
          locations: await nameLocations(google, customerId, item.location_ids),
        }),
      };
    }),
  );
}

/** So that a person sees places in the draft, and not only their IDs. */
async function nameLocations(google: GoogleAds, customerId: string, ids: string[]) {
  const rows = await google.search(
    customerId,
    `SELECT geo_target_constant.id, geo_target_constant.canonical_name
     FROM geo_target_constant WHERE geo_target_constant.id IN (${ids.join(', ')})`,
    ids.length,
  );
  const names = new Map(
    rows.map((row) => {
      const { id, canonicalName } = row.geoTargetConstant as { id: string; canonicalName: string };
      return [id, canonicalName];
    }),
  );
  return ids.map((id) => {
    const name = names.get(id);
    if (!name) throw new Error(`There's no location ${id}. Use find_ad_locations`);
    return { id, name };
  });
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
    case 'set_keyword_status':
    case 'remove_keyword':
      return keywordQuery(item.ad_group_id, item.criterion_id);
    case 'set_max_cpc':
      return item.criterion_id
        ? keywordQuery(item.ad_group_id, item.criterion_id)
        : `SELECT ad_group.id, ad_group.name, ad_group.cpc_bid_micros, campaign.name,
            campaign.bidding_strategy_type, customer.currency_code
            FROM ad_group WHERE ad_group.id = ${item.ad_group_id}`;
    case 'add_campaign_negative_keywords':
    case 'add_locations':
      return `SELECT campaign.id, campaign.name, campaign.status
        FROM campaign WHERE campaign.id = ${item.campaign_id}`;
    case 'remove_from_campaign':
      return `SELECT campaign_criterion.criterion_id, campaign_criterion.type,
        campaign_criterion.negative, campaign_criterion.display_name,
        campaign_criterion.keyword.text, campaign_criterion.keyword.match_type, campaign.name
        FROM campaign_criterion WHERE campaign.id = ${item.campaign_id}
        AND campaign_criterion.criterion_id = ${item.criterion_id}`;
    case 'add_sitelinks':
    case 'add_callouts':
      return item.campaign_id
        ? `SELECT campaign.id, campaign.name, campaign.status
            FROM campaign WHERE campaign.id = ${item.campaign_id}`
        : 'SELECT customer.id, customer.descriptive_name FROM customer';
    case 'remove_ad_extra': {
      const link = item.campaign_id ? 'campaign_asset' : 'customer_asset';
      return `SELECT ${link}.status, asset.id, asset.final_urls, asset.sitelink_asset.link_text,
        asset.sitelink_asset.description1, asset.sitelink_asset.description2,
        asset.callout_asset.callout_text${item.campaign_id ? ', campaign.name' : ''}
        FROM ${link} WHERE asset.id = ${item.asset_id} AND ${link}.field_type = '${item.kind}'
        AND ${link}.status != 'REMOVED'
        ${item.campaign_id ? `AND campaign.id = ${item.campaign_id}` : ''}`;
    }
    case 'set_bidding':
    case 'create_ad_group':
      return `SELECT campaign.id, campaign.name, campaign.status, campaign.bidding_strategy,
        campaign.bidding_strategy_type, campaign.target_spend.cpc_bid_ceiling_micros,
        campaign.maximize_conversions.target_cpa_micros, campaign.target_cpa.target_cpa_micros,
        campaign.maximize_conversion_value.target_roas, campaign.target_roas.target_roas,
        customer.currency_code
        FROM campaign WHERE campaign.id = ${item.campaign_id}`;
    case 'create_search_campaign':
      return 'SELECT customer.id, customer.currency_code FROM customer';
  }
}

function keywordQuery(adGroupId: string, criterionId: string): string {
  return `SELECT ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
    ad_group_criterion.keyword.match_type, ad_group_criterion.status, ad_group_criterion.negative,
    ad_group_criterion.cpc_bid_micros, ad_group.name, ad_group.cpc_bid_micros, campaign.name,
    campaign.bidding_strategy_type, customer.currency_code
    FROM ad_group_criterion WHERE ad_group_criterion.type = 'KEYWORD'
    AND ad_group.id = ${adGroupId} AND ad_group_criterion.criterion_id = ${criterionId}`;
}

/** `index` is the change's place in the draft, which keeps the IDs of new things apart. */
export function toOperations(
  customerId: string,
  item: Change,
  before: Row,
  maxDailyBudget: number,
  index: number,
): Operation[] {
  const customer = `customers/${customerId}`;
  switch (item.type) {
    case 'create_search_ad':
      return [createAd(`${customer}/adGroups/${item.ad_group_id}`, item, 'PAUSED')];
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
      const amountMicros = budgetMicros(item.amount, maxDailyBudget);
      const budget = before.campaignBudget as { resourceName: string; period?: string };
      if (budget.period !== 'DAILY') throw new Error("This campaign's budget isn't a daily one");
      return [
        {
          campaignBudgetOperation: {
            updateMask: 'amountMicros',
            update: {
              resourceName: budget.resourceName,
              amountMicros,
            },
          },
        },
      ];
    }
    case 'add_keywords':
      return item.keywords.map((keyword) =>
        createKeyword(`${customer}/adGroups/${item.ad_group_id}`, keyword, item.negative),
      );
    case 'set_keyword_status':
      return [
        setStatus(
          'adGroupCriterionOperation',
          `${customer}/adGroupCriteria/${item.ad_group_id}~${item.criterion_id}`,
          item.status,
        ),
      ];
    case 'remove_keyword':
      return [
        {
          adGroupCriterionOperation: {
            remove: `${customer}/adGroupCriteria/${item.ad_group_id}~${item.criterion_id}`,
          },
        },
      ];
    case 'set_max_cpc': {
      const { biddingStrategyType } = before.campaign as { biddingStrategyType?: string };
      if (!['MANUAL_CPC', 'ENHANCED_CPC'].includes(biddingStrategyType ?? '')) {
        throw new Error("This campaign's bids aren't set by hand, so Google would ignore this");
      }
      const [operation, resourceName] = item.criterion_id
        ? ['adGroupCriterionOperation', `adGroupCriteria/${item.ad_group_id}~${item.criterion_id}`]
        : ['adGroupOperation', `adGroups/${item.ad_group_id}`];
      return [
        {
          [operation as string]: {
            updateMask: 'cpcBidMicros',
            update: {
              resourceName: `${customer}/${resourceName}`,
              cpcBidMicros: toMicros(item.amount),
            },
          },
        },
      ];
    }
    case 'add_campaign_negative_keywords':
      return item.keywords.map((keyword) =>
        excludeFromCampaign(`${customer}/campaigns/${item.campaign_id}`, keyword),
      );
    case 'add_locations':
      return item.location_ids.map((id) =>
        createLocation(`${customer}/campaigns/${item.campaign_id}`, id, item.exclude),
      );
    case 'remove_from_campaign': {
      const { type } = before.campaignCriterion as { type?: string };
      if (type !== 'KEYWORD' && type !== 'LOCATION') {
        throw new Error('This can only remove negative keywords and locations');
      }
      return [
        {
          campaignCriterionOperation: {
            remove: `${customer}/campaignCriteria/${item.campaign_id}~${item.criterion_id}`,
          },
        },
      ];
    }
    case 'add_sitelinks':
    case 'add_callouts':
      return createExtras(customer, campaignName(customer, item), item, (n) => newId(index, n));
    case 'remove_ad_extra':
      return [
        item.campaign_id
          ? {
              campaignAssetOperation: {
                remove: `${customer}/campaignAssets/${item.campaign_id}~${item.asset_id}~${item.kind}`,
              },
            }
          : {
              customerAssetOperation: {
                remove: `${customer}/customerAssets/${item.asset_id}~${item.kind}`,
              },
            },
      ];
    case 'set_bidding': {
      if ((before.campaign as { biddingStrategy?: string }).biddingStrategy) {
        throw new Error(
          'This campaign shares its bidding strategy with others. Change that in Google Ads',
        );
      }
      const { mask, fields } = bid(item.bidding);
      return [
        {
          campaignOperation: {
            updateMask: mask,
            update: { resourceName: `${customer}/campaigns/${item.campaign_id}`, ...fields },
          },
        },
      ];
    }
    case 'create_ad_group':
      return createAdGroup(
        customer,
        `${customer}/campaigns/${item.campaign_id}`,
        newId(index, 0),
        item,
        'PAUSED',
      );
    case 'create_search_campaign': {
      const budget = `${customer}/campaignBudgets/${newId(index, 0)}`;
      const campaign = `${customer}/campaigns/${newId(index, 1)}`;
      return [
        {
          campaignBudgetOperation: {
            create: {
              resourceName: budget,
              amountMicros: budgetMicros(item.daily_budget, maxDailyBudget),
              period: 'DAILY',
              explicitlyShared: false,
            },
          },
        },
        {
          campaignOperation: {
            create: {
              resourceName: campaign,
              name: item.name,
              status: 'PAUSED',
              campaignBudget: budget,
              advertisingChannelType: 'SEARCH',
              networkSettings: {
                targetGoogleSearch: true,
                targetSearchNetwork: false,
                targetContentNetwork: false,
                targetPartnerSearchNetwork: false,
              },
              // Only people in the locations, and not everyone who's interested in them.
              geoTargetTypeSetting: { positiveGeoTargetType: 'PRESENCE' },
              containsEuPoliticalAdvertising: item.eu_political_ads
                ? 'CONTAINS_EU_POLITICAL_ADVERTISING'
                : 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
              ...bid(item.bidding).fields,
            },
          },
        },
        ...item.location_ids.map((id) => createLocation(campaign, id, false)),
        ...(item.negative_keywords ?? []).map((keyword) => excludeFromCampaign(campaign, keyword)),
        ...createExtras(customer, campaign, item, (n) => newId(index, n + 12)),
        // These are on, because the campaign itself is paused.
        ...item.ad_groups.flatMap((adGroup, place) =>
          createAdGroup(customer, campaign, newId(index, place + 2), adGroup, 'ENABLED'),
        ),
      ];
    }
  }
}

type Keyword = Extract<Change, { type: 'add_keywords' }>['keywords'][number];
type NewAd = Omit<Extract<Change, { type: 'create_search_ad' }>, 'type' | 'ad_group_id'>;
type NewAdGroup = Omit<Extract<Change, { type: 'create_ad_group' }>, 'type' | 'campaign_id'>;
type NewCampaign = Extract<Change, { type: 'create_search_campaign' }>;
type Extras = { [Key in 'sitelinks' | 'callouts']?: NewCampaign[Key] | undefined };

/**
 * Google takes a negative ID for something new, so that the rest of the request can use it. It
 * can't be used twice in a request. A campaign needs up to 52: its
 * budget, itself, 10 ad groups, 20 sitelinks and 20 callouts.
 */
function newId(index: number, place: number): string {
  return String(-(index * 100 + place + 1));
}

/** A millionth of the currency. Goes through cents, so it's always exact. */
function toMicros(amount: number): string {
  return String(Math.round(amount * 100) * 10_000);
}

function budgetMicros(amount: number, limit: number): string {
  if (!(amount <= limit)) {
    throw new Error(
      `${amount} a day is over the limit of ${limit}. A person can raise ` +
        'MAX_DAILY_BUDGET in the settings in businesses.json',
    );
  }
  return toMicros(amount);
}

/** The mask names a field that's left empty if there's no target, which clears the old one. */
function bid(bidding: Bidding): { mask: string; fields: Record<string, unknown> } {
  switch (bidding.strategy) {
    case 'maximize_clicks':
      return {
        mask: 'targetSpend.cpcBidCeilingMicros',
        fields: {
          targetSpend: bidding.max_cpc ? { cpcBidCeilingMicros: toMicros(bidding.max_cpc) } : {},
        },
      };
    case 'maximize_conversions':
      return {
        mask: 'maximizeConversions.targetCpaMicros',
        fields: {
          maximizeConversions: bidding.target_cpa
            ? { targetCpaMicros: toMicros(bidding.target_cpa) }
            : {},
        },
      };
    case 'maximize_conversion_value':
      return {
        mask: 'maximizeConversionValue.targetRoas',
        fields: {
          maximizeConversionValue: bidding.target_roas ? { targetRoas: bidding.target_roas } : {},
        },
      };
    case 'manual_cpc':
      return {
        mask: 'manualCpc.enhancedCpcEnabled',
        fields: { manualCpc: { enhancedCpcEnabled: false } },
      };
  }
}

function campaignName(customer: string, { campaign_id }: { campaign_id?: string | undefined }) {
  return campaign_id && `${customer}/campaigns/${campaign_id}`;
}

/** Sitelinks and callouts, for a campaign or, without one, the whole account. */
function createExtras(
  customer: string,
  campaign: string | undefined,
  { sitelinks = [], callouts = [] }: Extras,
  id: (place: number) => string,
): Operation[] {
  const assets = [
    ...sitelinks.map(({ text, url, descriptions }) => ({
      fieldType: 'SITELINK',
      content: {
        finalUrls: [url],
        sitelinkAsset: {
          linkText: text,
          ...(descriptions && { description1: descriptions[0], description2: descriptions[1] }),
        },
      },
    })),
    ...callouts.map((calloutText) => ({
      fieldType: 'CALLOUT',
      content: { calloutAsset: { calloutText } },
    })),
  ];
  return assets.flatMap(({ fieldType, content }, place) => {
    const asset = `${customer}/assets/${id(place)}`;
    return [
      { assetOperation: { create: { resourceName: asset, ...content } } },
      campaign
        ? { campaignAssetOperation: { create: { campaign, asset, fieldType } } }
        : { customerAssetOperation: { create: { asset, fieldType } } },
    ];
  });
}

function createAdGroup(
  customer: string,
  campaign: string,
  id: string,
  given: NewAdGroup,
  status: 'ENABLED' | 'PAUSED',
): Operation[] {
  const adGroup = `${customer}/adGroups/${id}`;
  return [
    {
      adGroupOperation: {
        create: {
          resourceName: adGroup,
          campaign,
          name: given.name,
          status,
          type: 'SEARCH_STANDARD',
          ...(given.max_cpc && { cpcBidMicros: toMicros(given.max_cpc) }),
        },
      },
    },
    ...given.keywords.map((keyword) => createKeyword(adGroup, keyword, false)),
    createAd(adGroup, given.ad, 'ENABLED'),
  ];
}

function createAd(adGroup: string, ad: NewAd, status: 'ENABLED' | 'PAUSED'): Operation {
  if (ad.path2 && !ad.path1) throw new Error('path2 needs path1');
  return {
    adGroupAdOperation: {
      create: {
        adGroup,
        status,
        ad: { finalUrls: ad.final_urls, responsiveSearchAd: searchAd(ad) },
      },
    },
  };
}

function createKeyword(adGroup: string, { text, match }: Keyword, negative: boolean): Operation {
  return {
    adGroupCriterionOperation: {
      create: {
        adGroup,
        keyword: { text, matchType: match },
        ...(negative ? { negative: true } : { status: 'ENABLED' }),
      },
    },
  };
}

function excludeFromCampaign(campaign: string, { text, match }: Keyword): Operation {
  return {
    campaignCriterionOperation: {
      create: { campaign, negative: true, keyword: { text, matchType: match } },
    },
  };
}

function createLocation(campaign: string, id: string, negative: boolean): Operation {
  return {
    campaignCriterionOperation: {
      create: {
        campaign,
        ...(negative && { negative }),
        location: { geoTargetConstant: `geoTargetConstants/${id}` },
      },
    },
  };
}

function setStatus(operation: string, resourceName: string, value: string): Operation {
  return { [operation]: { updateMask: 'status', update: { resourceName, status: value } } };
}

function searchAd(item: { [Key in keyof NewAd]?: NewAd[Key] | undefined }) {
  const assets = (list: NonNullable<typeof item.headlines>) =>
    list.map(({ text, pinned }) => ({ text, ...(pinned && { pinnedField: pinned }) }));
  return {
    ...(item.headlines && { headlines: assets(item.headlines) }),
    ...(item.descriptions && { descriptions: assets(item.descriptions) }),
    ...(item.path1 !== undefined && { path1: item.path1 }),
    ...(item.path2 !== undefined && { path2: item.path2 }),
  };
}
