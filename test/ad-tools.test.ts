import { beforeEach, describe, expect, it } from 'vitest';
import { callTool, mockFetch } from './helpers.ts';

const CUSTOMER = '1234567890';
const customer = `customers/${CUSTOMER}`;
type Sent = Record<string, unknown>;

let sent: { path: string; body: Sent }[];
/** What Google answers a query with, by the resource after FROM. */
let rows: Record<string, Sent[]>;

beforeEach(() => {
  sent = [];
  rows = {
    customer: [{ customer: { id: CUSTOMER, currencyCode: 'USD' } }],
    campaign: [{ campaign: { id: '7', name: 'Brand', biddingStrategyType: 'MANUAL_CPC' } }],
    ad_group: [{ adGroup: { id: '8' }, campaign: { biddingStrategyType: 'MANUAL_CPC' } }],
    ad_group_criterion: [
      {
        adGroupCriterion: { criterionId: '9', keyword: { text: 'shoes', matchType: 'EXACT' } },
        campaign: { biddingStrategyType: 'MANUAL_CPC' },
      },
    ],
    campaign_asset: [{ asset: { id: '4', calloutAsset: { calloutText: 'Old' } } }],
    customer_asset: [{ asset: { id: '3', sitelinkAsset: { linkText: 'Sale' } } }],
    campaign_criterion: [{ campaignCriterion: { criterionId: '5', type: 'LOCATION' } }],
    geo_target_constant: [
      { geoTargetConstant: { id: '200', canonicalName: 'Springfield,Example' } },
      { geoTargetConstant: { id: '100', canonicalName: 'Shelbyville,Example' } },
    ],
  };
  mockFetch((url, init) => {
    if (url.host === 'oauth2.googleapis.com') return { access_token: 'access-1', expires_in: 3599 };
    const body = JSON.parse(String(init.body));
    sent.push({ path: url.pathname.replace('/v26/', ''), body });
    if (url.pathname.endsWith(':mutate')) return {};
    if (url.pathname.endsWith(':generateKeywordIdeas')) {
      return {
        results: [
          {
            text: 'running shoes',
            keywordIdeaMetrics: { avgMonthlySearches: '900', monthlySearchVolumes: [{}] },
          },
        ],
      };
    }
    const found = rows[/FROM (\w+)/.exec(body.query)?.[1] ?? ''] ?? [];
    const ids = /\.id IN \(([\d, ]+)\)/.exec(body.query)?.[1]?.split(', ');
    return {
      results: ids
        ? found.filter((row) => ids.includes((row.geoTargetConstant as { id: string }).id))
        : found,
    };
  });
});

const use = async (name: string, args: Sent = {}) =>
  JSON.parse(
    await callTool(name, { customer_id: '123-456-7890', ...args }, { email: 'reader@example.com' }),
  );
const lastQuery = () => String(sent.at(-1)?.body.query).replace(/\s+/g, ' ');
const period = { from: '2026-01-01', to: '2026-01-31' };

/** The operations that Google is asked to check for a draft with these changes. */
async function operations(...changes: Sent[]): Promise<Record<string, Sent>[]> {
  await callTool('draft_ad_changes', { customer_id: CUSTOMER, summary: 'Test', changes });
  return sent.at(-1)?.body.mutateOperations as Record<string, Sent>[];
}

const text = (value: string) => ({ text: value });
const adGroup = {
  name: 'Shoes',
  keywords: [{ text: 'red shoes', match: 'PHRASE' }],
  ad: {
    final_urls: ['https://example.com/'],
    headlines: ['One', 'Two', 'Three'].map(text),
    descriptions: ['First', 'Second'].map(text),
  },
};
const campaign = {
  type: 'create_search_campaign',
  name: 'Spring',
  daily_budget: 20.5,
  bidding: { strategy: 'maximize_conversions', target_cpa: 15 },
  location_ids: ['100', '200'],
  negative_keywords: [{ text: 'free', match: 'BROAD' }],
  ad_groups: [adGroup, { ...adGroup, name: 'Boots' }],
  eu_political_ads: false,
};

describe('looking closer', () => {
  it('asks only about the dates, campaign and ad group given', async () => {
    for (const name of ['list_keywords', 'list_search_terms']) {
      await use(name, { ...period, campaign_id: '7', ad_group_id: '8' });
      expect(lastQuery()).toContain(
        "WHERE segments.date BETWEEN '2026-01-01' AND '2026-01-31' AND campaign.id = 7 AND ad_group.id = 8",
      );
    }
    await use('ad_results_over_time', { ...period, by: 'week' });
    expect(lastQuery()).toMatch(
      /SELECT segments\.week, .* FROM customer .* ORDER BY segments\.week$/,
    );
    await use('ad_results_over_time', { ...period, by: 'device', campaign_id: '7' });
    expect(lastQuery()).toContain('FROM campaign WHERE');
  });

  it('gives the change history the dates and limit that Google insists on', async () => {
    await use('list_ad_account_changes', { campaign_id: '7', limit: 20 });
    expect(lastQuery()).toMatch(/change_date_time >= '\d{4}-\d\d-\d\d'/);
    expect(lastQuery()).toContain(`change_event.campaign = '${customer}/campaigns/7'`);
    expect(lastQuery()).toMatch(/LIMIT 20$/);
    await expect(use('list_ad_account_changes', { days: 30 })).rejects.toThrow();
  });

  it('lists links and callouts for the account, its campaigns and its ad groups', async () => {
    const { account, campaigns, ad_groups } = await use('list_ad_extras', {
      ...period,
      campaign_id: '7',
    });
    expect([account[0].asset.id, campaigns[0].asset.id, ad_groups]).toEqual(['3', '4', []]);
    const queries = sent.map(({ body }) => String(body.query));
    // The account's own show in every campaign, so they're never left out.
    expect(queries.map((query) => query.includes('campaign.id = 7'))).toEqual([false, true, true]);
  });

  it('refuses a name that could change the query', async () => {
    for (const name of ["x' OR", '%', 'a_b', '']) {
      await expect(use('find_ad_locations', { name })).rejects.toThrow();
    }
    await use('find_ad_locations', { name: 'São Paulo', country: 'BR' });
    expect(lastQuery()).toContain("LIKE '%São Paulo%'");
  });

  it('finds keyword ideas from words, a page, or both', async () => {
    expect(await use('find_keyword_ideas', { words: ['shoes'], location_ids: ['100'] })).toEqual([
      { text: 'running shoes', avgMonthlySearches: '900' },
    ]);
    expect(sent.at(-1)).toMatchObject({
      path: `${customer}:generateKeywordIdeas`,
      body: {
        keywordSeed: { keywords: ['shoes'] },
        geoTargetConstants: ['geoTargetConstants/100'],
      },
    });
    const url = 'https://example.com/shoes';
    await use('find_keyword_ideas', { url });
    expect(sent.at(-1)?.body).toMatchObject({ urlSeed: { url } });
    await use('find_keyword_ideas', { url, words: ['shoes'] });
    expect(sent.at(-1)?.body).toMatchObject({ keywordAndUrlSeed: { url, keywords: ['shoes'] } });
    await expect(use('find_keyword_ideas')).rejects.toThrow('Give some words');
  });
});

describe('a new campaign', () => {
  it('is made paused, in one go, with everything in it', async () => {
    const made = await operations(campaign);
    const [budget, itself, ...rest] = made.map((operation) => {
      const [kind, value] = Object.entries(operation)[0] ?? [];
      return { kind, ...(value?.create as Sent) } as Sent;
    });
    expect(budget).toMatchObject({ amountMicros: '20500000', explicitlyShared: false });
    expect(itself).toMatchObject({
      status: 'PAUSED',
      campaignBudget: budget?.resourceName,
      maximizeConversions: { targetCpaMicros: '15000000' },
      containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
    });
    expect(rest.map((operation) => operation.kind)).toEqual([
      ...Array(3).fill('campaignCriterionOperation'),
      ...Array(2)
        .fill(['adGroupOperation', 'adGroupCriterionOperation', 'adGroupAdOperation'])
        .flat(),
    ]);
    for (const part of rest.slice(0, 3)) expect(part.campaign).toBe(itself?.resourceName);
    const [shoes, keyword, ad, boots] = rest.slice(3);
    expect(shoes?.campaign).toBe(itself?.resourceName);
    expect(keyword?.adGroup).toBe(shoes?.resourceName);
    expect(ad?.adGroup).toBe(shoes?.resourceName);
    expect(boots?.resourceName).not.toBe(shoes?.resourceName);
  });

  it('never shares an ID with another one in the same draft', async () => {
    const adGroups = Array.from({ length: 10 }, (_, n) => ({ ...adGroup, name: `Group ${n}` }));
    const sitelinks = Array.from({ length: 20 }, (_, n) => ({
      text: `Link ${n}`,
      url: `https://example.com/${n}`,
    }));
    const callouts = Array.from({ length: 20 }, (_, n) => `Callout ${n}`);
    const big = { ...campaign, ad_groups: adGroups, sitelinks, callouts };
    const made = await operations(
      big,
      { ...big, name: 'Summer' },
      {
        type: 'create_ad_group',
        campaign_id: '7',
        ...adGroup,
      },
    );
    const ids = made
      .flatMap((operation) => Object.values(operation))
      .map((value) => (value.create as Sent).resourceName)
      .filter(Boolean)
      .map((name) => String(name).split('/').at(-1));
    expect(ids).toHaveLength(52 + 52 + 1);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is held to the budget limit', async () => {
    await expect(operations({ ...campaign, daily_budget: 100.01 })).rejects.toThrow(
      'over the limit of 100',
    );
  });

  it('shows the names of its locations in the draft, in the same order', async () => {
    const args = { customer_id: CUSTOMER, summary: 'Test', changes: [campaign] };
    const { before } = JSON.parse(await callTool('draft_ad_changes', args));
    expect(before[0].locations).toEqual([
      { id: '100', name: 'Shelbyville,Example' },
      { id: '200', name: 'Springfield,Example' },
    ]);
    await expect(operations({ ...campaign, location_ids: ['404'] })).rejects.toThrow(
      'no location 404',
    );
  });
});

describe('links and callouts', () => {
  const sitelink = {
    text: 'Workshops',
    url: 'https://example.com/workshops',
    descriptions: ['Learn to repair', 'Every Saturday'],
  };

  it('are added to a campaign, or to the whole account', async () => {
    const asset = `${customer}/assets/-1`;
    const link = {
      assetOperation: {
        create: {
          resourceName: asset,
          finalUrls: ['https://example.com/workshops'],
          sitelinkAsset: {
            linkText: 'Workshops',
            description1: 'Learn to repair',
            description2: 'Every Saturday',
          },
        },
      },
    };
    expect(
      await operations({ type: 'add_sitelinks', campaign_id: '7', sitelinks: [sitelink] }),
    ).toEqual([
      link,
      {
        campaignAssetOperation: {
          create: { campaign: `${customer}/campaigns/7`, asset, fieldType: 'SITELINK' },
        },
      },
    ]);
    expect(await operations({ type: 'add_sitelinks', sitelinks: [sitelink] })).toEqual([
      link,
      { customerAssetOperation: { create: { asset, fieldType: 'SITELINK' } } },
    ]);
    expect(await operations({ type: 'add_callouts', callouts: ['Free returns'] })).toEqual([
      {
        assetOperation: {
          create: { resourceName: asset, calloutAsset: { calloutText: 'Free returns' } },
        },
      },
      { customerAssetOperation: { create: { asset, fieldType: 'CALLOUT' } } },
    ]);
  });

  it('are removed only from where they were added', async () => {
    const remove = { type: 'remove_ad_extra', kind: 'CALLOUT' };
    expect(
      await operations(
        { ...remove, campaign_id: '7', asset_id: '4' },
        { ...remove, asset_id: '3', kind: 'SITELINK' },
      ),
    ).toEqual([
      { campaignAssetOperation: { remove: `${customer}/campaignAssets/7~4~CALLOUT` } },
      { customerAssetOperation: { remove: `${customer}/customerAssets/3~SITELINK` } },
    ]);
    rows.campaign_asset = [];
    await expect(operations({ ...remove, campaign_id: '7', asset_id: '4' })).rejects.toThrow(
      "There's nothing with the ID",
    );
  });

  it('need both lines of a description, or neither', async () => {
    const sitelinks = [{ ...sitelink, descriptions: ['Only one'] }];
    await expect(operations({ type: 'add_sitelinks', sitelinks })).rejects.toThrow();
  });
});

describe('other changes', () => {
  it('are written the way Google wants', async () => {
    const keyword = { ad_group_id: '8', criterion_id: '9' };
    const name = `${customer}/adGroupCriteria/8~9`;
    const [paused, removed, bid, groupBid, negative, excluded, gone] = await operations(
      { type: 'set_keyword_status', ...keyword, status: 'PAUSED' },
      { type: 'remove_keyword', ...keyword },
      { type: 'set_max_cpc', ...keyword, amount: 1.15 },
      { type: 'set_max_cpc', ad_group_id: '8', amount: 2 },
      {
        type: 'add_campaign_negative_keywords',
        campaign_id: '7',
        keywords: [{ text: 'free', match: 'BROAD' }],
      },
      { type: 'add_locations', campaign_id: '7', location_ids: ['100'], exclude: true },
      { type: 'remove_from_campaign', campaign_id: '7', criterion_id: '5' },
    );
    expect(paused).toEqual({
      adGroupCriterionOperation: {
        updateMask: 'status',
        update: { resourceName: name, status: 'PAUSED' },
      },
    });
    expect(removed).toEqual({ adGroupCriterionOperation: { remove: name } });
    expect(bid).toEqual({
      adGroupCriterionOperation: {
        updateMask: 'cpcBidMicros',
        update: { resourceName: name, cpcBidMicros: '1150000' },
      },
    });
    expect(groupBid).toMatchObject({
      adGroupOperation: { update: { resourceName: `${customer}/adGroups/8` } },
    });
    expect(negative).toMatchObject({
      campaignCriterionOperation: { create: { negative: true, keyword: { text: 'free' } } },
    });
    expect(excluded).toMatchObject({
      campaignCriterionOperation: {
        create: { negative: true, location: { geoTargetConstant: 'geoTargetConstants/100' } },
      },
    });
    expect(gone).toEqual({
      campaignCriterionOperation: { remove: `${customer}/campaignCriteria/7~5` },
    });
  });

  it('clear an old bidding target if there is no new one', async () => {
    const set = (bidding: Sent) => operations({ type: 'set_bidding', campaign_id: '7', bidding });
    const update = { resourceName: `${customer}/campaigns/7` };
    expect(await set({ strategy: 'maximize_conversions' })).toEqual([
      {
        campaignOperation: {
          updateMask: 'maximizeConversions.targetCpaMicros',
          update: { ...update, maximizeConversions: {} },
        },
      },
    ]);
    expect(await set({ strategy: 'maximize_conversion_value', target_roas: 4 })).toEqual([
      {
        campaignOperation: {
          updateMask: 'maximizeConversionValue.targetRoas',
          update: { ...update, maximizeConversionValue: { targetRoas: 4 } },
        },
      },
    ]);
  });

  it('are refused where they would do nothing, or too much', async () => {
    rows.ad_group = [{ campaign: { biddingStrategyType: 'TARGET_SPEND' } }];
    await expect(operations({ type: 'set_max_cpc', ad_group_id: '8', amount: 1 })).rejects.toThrow(
      "aren't set by hand",
    );
    rows.campaign = [{ campaign: { biddingStrategy: `${customer}/biddingStrategies/1` } }];
    await expect(
      operations({ type: 'set_bidding', campaign_id: '7', bidding: { strategy: 'manual_cpc' } }),
    ).rejects.toThrow('shares its bidding strategy');
    rows.campaign_criterion = [{ campaignCriterion: { type: 'DEVICE' } }];
    await expect(
      operations({ type: 'remove_from_campaign', campaign_id: '7', criterion_id: '5' }),
    ).rejects.toThrow('only remove negative keywords and locations');
    expect(sent.filter(({ path }) => path.endsWith(':mutate'))).toEqual([]);
  });
});
