/** Tools that look closer at an ad account. None of them changes anything. */
import { z } from 'zod';
import type { Env } from '../env.ts';
import { addDays, localDate } from '../ledger/values.ts';
import { json, READ_ONLY, type Tools } from '../mcp.ts';
import { GoogleAds } from './google.ts';
import { campaignId, customerId, date } from './schemas.ts';

const RESULTS = `metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.ctr,
  metrics.average_cpc, metrics.conversions, metrics.conversions_value,
  metrics.cost_per_conversion, customer.currency_code`;

const SPLITS = {
  day: 'segments.date',
  week: 'segments.week',
  month: 'segments.month',
  day_of_week: 'segments.day_of_week',
  hour: 'segments.hour',
  device: 'segments.device',
  network: 'segments.ad_network_type',
} as const;
type Split = keyof typeof SPLITS;

const adGroupId = z.string().regex(/^\d+$/).optional().describe('Only this ad group');
const upTo = (most: number, usual: number) => z.number().int().min(1).max(most).default(usual);
const limit = upTo(1000, 100);
const about = { customer_id: customerId, campaign_id: campaignId, from: date, to: date };

interface Period {
  from: string;
  to: string;
  campaign_id?: string | undefined;
  ad_group_id?: string | undefined;
}

export function addReportTools(server: Tools, env: Env): void {
  const search = async (customer: string, query: string, most: number) =>
    json(await new GoogleAds(env).search(customer, query, most));

  server.registerTool(
    'ad_results_over_time',
    {
      description:
        'Cost, clicks and conversions of an ad account or campaign, split by day, week, month, day of the week, hour, device or network. Anything without results is left out.',
      inputSchema: z.object({ ...about, by: z.enum(Object.keys(SPLITS) as [Split, ...Split[]]) }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, by, ...period }) =>
      search(
        customer_id,
        `SELECT ${SPLITS[by]}, ${RESULTS} FROM ${period.campaign_id ? 'campaign' : 'customer'}
         WHERE ${during(period)} ORDER BY ${SPLITS[by]}`,
        1000,
      ),
  );

  server.registerTool(
    'list_ad_groups',
    {
      description: 'Ad groups with their status, bid and results between two dates.',
      inputSchema: z.object({ ...about, limit }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, limit: most, ...period }) =>
      search(
        customer_id,
        `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, ad_group.status,
           ad_group.cpc_bid_micros, ${RESULTS}
         FROM ad_group WHERE ${during(period)} AND ad_group.status != 'REMOVED'
         ORDER BY metrics.cost_micros DESC`,
        most,
      ),
  );

  server.registerTool(
    'list_keywords',
    {
      description:
        "Keywords with their match type, status, bid, quality score (1 to 10) and results between two dates. Leaves out negative ones, which are in list_campaign_targeting or, for an ad group's own, query_ads.",
      inputSchema: z.object({ ...about, ad_group_id: adGroupId, limit }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, limit: most, ...period }) =>
      search(
        customer_id,
        `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name,
           ad_group_criterion.criterion_id, ad_group_criterion.keyword.text,
           ad_group_criterion.keyword.match_type, ad_group_criterion.status,
           ad_group_criterion.approval_status, ad_group_criterion.effective_cpc_bid_micros,
           ad_group_criterion.quality_info.quality_score,
           ad_group_criterion.quality_info.creative_quality_score,
           ad_group_criterion.quality_info.post_click_quality_score,
           ad_group_criterion.quality_info.search_predicted_ctr, ${RESULTS}
         FROM keyword_view WHERE ${during(period)} AND ad_group_criterion.status != 'REMOVED'
         ORDER BY metrics.cost_micros DESC`,
        most,
      ),
  );

  server.registerTool(
    'list_search_terms',
    {
      description:
        'What people searched for when they saw the ads, with the cost and results of each, and whether it is already a keyword (ADDED) or excluded. Use it to find new keywords, and searches to exclude. Google leaves out rare searches.',
      inputSchema: z.object({ ...about, ad_group_id: adGroupId, limit }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, limit: most, ...period }) =>
      search(
        customer_id,
        `SELECT search_term_view.search_term, search_term_view.status, campaign.id, campaign.name,
           ad_group.id, ad_group.name, ${RESULTS}
         FROM search_term_view WHERE ${during(period)}
         ORDER BY metrics.cost_micros DESC`,
        most,
      ),
  );

  server.registerTool(
    'list_campaign_targeting',
    {
      description:
        "A campaign's locations, languages and negative keywords, with the IDs that remove_from_campaign needs. A campaign without locations shows its ads everywhere.",
      inputSchema: z.object({
        customer_id: customerId,
        campaign_id: z.string().regex(/^\d+$/),
        limit,
      }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, campaign_id, limit: most }) =>
      search(
        customer_id,
        `SELECT campaign_criterion.criterion_id, campaign_criterion.type,
           campaign_criterion.negative, campaign_criterion.display_name,
           campaign_criterion.keyword.text, campaign_criterion.keyword.match_type
         FROM campaign_criterion WHERE campaign.id = ${campaign_id}
         AND campaign_criterion.status != 'REMOVED'
         AND campaign_criterion.type IN ('LOCATION', 'PROXIMITY', 'LANGUAGE', 'KEYWORD')`,
        most,
      ),
  );

  server.registerTool(
    'list_ad_extras',
    {
      description:
        "The sitelinks and callouts shown under ads, for the whole ad account, its campaigns and its ad groups, with whether each can show, and results between two dates. The results are of the ads they were shown with, not clicks on the link itself: for those, split by segments.asset_interaction_target in query_ads. An ad group's own can only be changed in Google Ads.",
      inputSchema: z.object({ ...about, limit }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, limit: most, campaign_id, ...dates }) => {
      const google = new GoogleAds(env);
      const list = (link: string, names: string, period: Period) =>
        google.search(
          customer_id,
          `SELECT ${names} asset.id, asset.final_urls, asset.sitelink_asset.link_text,
             asset.sitelink_asset.description1, asset.sitelink_asset.description2,
             asset.callout_asset.callout_text, ${link}.field_type, ${link}.status,
             ${link}.primary_status, ${link}.primary_status_reasons, ${link}.source, ${RESULTS}
           FROM ${link} WHERE ${during(period)} AND ${link}.status != 'REMOVED'
           AND ${link}.field_type IN ('SITELINK', 'CALLOUT')
           ORDER BY metrics.impressions DESC`,
          most,
        );
      const [account, campaigns, adGroups] = await Promise.all([
        list('customer_asset', '', dates),
        list('campaign_asset', 'campaign.id, campaign.name,', { ...dates, campaign_id }),
        list('ad_group_asset', 'campaign.id, campaign.name, ad_group.id, ad_group.name,', {
          ...dates,
          campaign_id,
        }),
      ]);
      return json({ account, campaigns, ad_groups: adGroups });
    },
  );

  server.registerTool(
    'list_ad_recommendations',
    {
      description:
        "Google's own suggestions for the ad account, with the results it expects. They can't be applied from here, but most can be drafted with draft_ad_changes.",
      inputSchema: z.object({ customer_id: customerId, limit }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, limit: most }) =>
      search(
        customer_id,
        `SELECT recommendation.type, recommendation.campaign, recommendation.campaigns,
           recommendation.ad_group, recommendation.impact, recommendation.keyword_recommendation,
           recommendation.campaign_budget_recommendation
         FROM recommendation WHERE recommendation.dismissed = FALSE`,
        most,
      ),
  );

  server.registerTool(
    'list_ad_account_changes',
    {
      description:
        'Who changed what in the ad account, newest first, including changes made in Google Ads itself. Use it to find out why results changed. Google keeps 30 days.',
      inputSchema: z.object({
        customer_id: customerId,
        campaign_id: campaignId,
        days: z.number().int().min(1).max(29).default(14),
        limit: upTo(200, 50),
      }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, campaign_id, days, limit: most }) => {
      const today = localDate(new Date(), env.TIMEZONE);
      return search(
        customer_id,
        `SELECT change_event.change_date_time, change_event.user_email, change_event.client_type,
           change_event.change_resource_type, change_event.resource_change_operation,
           change_event.changed_fields, change_event.campaign, change_event.ad_group,
           change_event.old_resource, change_event.new_resource
         FROM change_event
         WHERE change_event.change_date_time >= '${addDays(today, -days)}'
         AND change_event.change_date_time <= '${addDays(today, 1)}'
         ${campaign_id ? `AND change_event.campaign = 'customers/${customer_id}/campaigns/${campaign_id}'` : ''}
         ORDER BY change_event.change_date_time DESC LIMIT ${most}`,
        most,
      );
    },
  );

  server.registerTool(
    'find_ad_locations',
    {
      description:
        'Finds places that ads can be shown in, by their English name, with the IDs that a draft needs.',
      inputSchema: z.object({
        customer_id: customerId,
        name: z
          .string()
          .regex(/^[\p{L}\p{N} .-]+$/u, 'Use only letters, numbers, spaces, dots and dashes')
          .describe('Part of the name, like Springfield'),
        country: z
          .string()
          .regex(/^[A-Z]{2}$/)
          .optional()
          .describe('Two letters, like US'),
      }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, name, country }) =>
      search(
        customer_id,
        `SELECT geo_target_constant.id, geo_target_constant.canonical_name,
           geo_target_constant.target_type, geo_target_constant.country_code
         FROM geo_target_constant WHERE geo_target_constant.name LIKE '%${name}%'
         AND geo_target_constant.status = 'ENABLED'
         ${country ? `AND geo_target_constant.country_code = '${country}'` : ''}`,
        50,
      ),
  );

  server.registerTool(
    'find_keyword_ideas',
    {
      description:
        "Searches related to some words or a page, with how often people make them, how much competition there is, and what the top places cost. From Google's keyword planner, which needs Basic access to the Google Ads API.",
      inputSchema: z.object({
        customer_id: customerId,
        words: z.array(z.string().min(1).max(80)).max(20).default([]),
        url: z
          .url({ protocol: /^https?$/ })
          .optional()
          .describe('A page to take ideas from'),
        location_ids: z
          .array(z.string().regex(/^\d+$/))
          .max(10)
          .default([])
          .describe('From find_ad_locations. Without any, it counts everywhere'),
        language_id: z.string().regex(/^\d+$/).default('1000').describe('1000 is English'),
        limit,
      }),
      annotations: READ_ONLY,
    },
    async ({ customer_id, words, url, location_ids, language_id, limit: most }) => {
      if (!words.length && !url) throw new Error('Give some words, a url, or both');
      const ideas = await new GoogleAds(env).keywordIdeas(customer_id, {
        language: `languageConstants/${language_id}`,
        geoTargetConstants: location_ids.map((id) => `geoTargetConstants/${id}`),
        keywordPlanNetwork: 'GOOGLE_SEARCH',
        pageSize: most,
        ...(words.length && url
          ? { keywordAndUrlSeed: { keywords: words, url } }
          : url
            ? { urlSeed: { url } }
            : { keywordSeed: { keywords: words } }),
      });
      return json(
        ideas.slice(0, most).map(({ text, keywordIdeaMetrics }) => {
          // Each month's own count is left out, because it's twelve rows for every idea.
          const { monthlySearchVolumes: _, ...metrics } = (keywordIdeaMetrics ?? {}) as Record<
            string,
            unknown
          >;
          return { text, ...metrics };
        }),
      );
    },
  );
}

function during({ from, to, campaign_id, ad_group_id }: Period): string {
  return [
    `segments.date BETWEEN '${from}' AND '${to}'`,
    ...(campaign_id ? [`campaign.id = ${campaign_id}`] : []),
    ...(ad_group_id ? [`ad_group.id = ${ad_group_id}`] : []),
  ].join(' AND ');
}
