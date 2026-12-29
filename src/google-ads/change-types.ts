/** The changes that can be drafted. The dashboard uses this too, so nothing here needs a Worker. */
import { z } from 'zod';

const id = z.string().regex(/^\d+$/, 'Must be only digits');
const urls = z.array(z.url({ protocol: /^https?$/ })).min(1);
const path = z.string().describe('Shown after the domain. Up to 15 characters');

// Google checks the lengths. They can't be checked here, because {KeyWord:...} and wide
// characters count differently.
function texts(most: number, least: number, length: number) {
  return z
    .array(
      z.object({
        text: z.string().min(1).describe(`Up to ${length} characters`),
        pinned: z
          .enum(['HEADLINE_1', 'HEADLINE_2', 'HEADLINE_3', 'DESCRIPTION_1', 'DESCRIPTION_2'])
          .optional()
          .describe('Shows it only in this place'),
      }),
    )
    .min(least)
    .max(most);
}
const headlines = texts(15, 3, 30);
const descriptions = texts(4, 2, 90);

const status = z.enum(['ENABLED', 'PAUSED']);

const money = z.number().positive().multipleOf(0.01).describe("In the ad account's currency");
const keywords = z
  .array(
    z.object({
      text: z.string().min(1).max(80),
      match: z.enum(['EXACT', 'PHRASE', 'BROAD']),
    }),
  )
  .min(1)
  .max(100);
const locationIds = z.array(id).min(1).max(50).describe('From find_ad_locations');

const bidding = z.discriminatedUnion('strategy', [
  z.object({
    strategy: z.literal('maximize_clicks'),
    max_cpc: money.optional().describe('The most to pay for a click'),
  }),
  z.object({
    strategy: z.literal('maximize_conversions').describe('Needs conversion tracking'),
    target_cpa: money.optional().describe('What each conversion should cost on average'),
  }),
  z.object({
    strategy: z.literal('maximize_conversion_value').describe('Needs conversion values'),
    target_roas: z.number().positive().optional().describe('4 means 4 back for each 1 spent'),
  }),
  z.object({
    strategy: z.literal('manual_cpc').describe('Bids are set by hand with set_max_cpc'),
  }),
]);
export type Bidding = z.infer<typeof bidding>;

const newAdGroup = {
  name: z.string().min(1).max(255),
  keywords,
  max_cpc: money.optional().describe('Only for manual_cpc'),
  ad: z.object({
    final_urls: urls,
    headlines,
    descriptions,
    path1: path.optional(),
    path2: path.optional().describe('Needs path1'),
  }),
};

// Google checks these lengths too, because wide characters count double.
const sitelinks = z
  .array(
    z.object({
      text: z.string().min(1).describe('Up to 25 characters'),
      url: z.url({ protocol: /^https?$/ }).describe("A different page than the ad's own"),
      descriptions: z
        .array(z.string().min(1).describe('Up to 35 characters'))
        .length(2)
        .optional()
        .describe('Two lines shown under the link'),
    }),
  )
  .min(1)
  .max(20);
const callouts = z
  .array(z.string().min(1).describe('Up to 25 characters, like Free delivery'))
  .min(1)
  .max(20);
const wholeAccount = id
  .optional()
  .describe('Left out, it is for the whole ad account, so for every campaign in it');

export const change = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_search_ad').describe('A responsive search ad. It starts paused.'),
    ad_group_id: id,
    final_urls: urls,
    headlines,
    descriptions,
    path1: path.optional(),
    path2: path.optional().describe('Needs path1'),
  }),
  z.object({
    type: z
      .literal('update_search_ad')
      .describe('Lists replace the whole list, so include what should stay, with its pins.'),
    ad_id: id,
    final_urls: urls.optional(),
    headlines: headlines.optional(),
    descriptions: descriptions.optional(),
    path1: path.optional(),
    path2: path.optional(),
  }),
  z.object({ type: z.literal('set_ad_status'), ad_group_id: id, ad_id: id, status }),
  z.object({ type: z.literal('set_ad_group_status'), ad_group_id: id, status }),
  z.object({ type: z.literal('set_campaign_status'), campaign_id: id, status }),
  z.object({
    type: z.literal('set_daily_budget'),
    campaign_id: id,
    amount: money,
  }),
  z.object({
    type: z.literal('add_keywords'),
    ad_group_id: id,
    keywords,
    negative: z.boolean().default(false).describe('Keeps ads from showing for them'),
  }),
  z.object({
    type: z.literal('set_keyword_status'),
    ad_group_id: id,
    criterion_id: id.describe('From list_keywords'),
    status,
  }),
  z.object({
    type: z
      .literal('remove_keyword')
      .describe("Also for an ad group's negative keywords. To stop one for a while, pause it."),
    ad_group_id: id,
    criterion_id: id,
  }),
  z.object({
    type: z
      .literal('set_max_cpc')
      .describe('The most to pay for a click. Only for campaigns with manual bidding.'),
    ad_group_id: id,
    criterion_id: id.optional().describe('Only this keyword, and not the whole ad group'),
    amount: money,
  }),
  z.object({
    type: z
      .literal('add_campaign_negative_keywords')
      .describe('Keeps every ad in the campaign from showing for them'),
    campaign_id: id,
    keywords,
  }),
  z.object({
    type: z.literal('add_locations'),
    campaign_id: id,
    location_ids: locationIds,
    exclude: z.boolean().default(false).describe('Keeps ads from showing there'),
  }),
  z.object({
    type: z
      .literal('remove_from_campaign')
      .describe(
        'Removes a negative keyword or a location. Without any location, a campaign shows its ads everywhere, so never remove the last one unless that is what they want.',
      ),
    campaign_id: id,
    criterion_id: id.describe('From list_campaign_targeting'),
  }),
  z.object({ type: z.literal('set_bidding'), campaign_id: id, bidding }),
  z.object({
    type: z
      .literal('add_sitelinks')
      .describe(
        'Extra links under the ads. They can show as soon as this is published, if the ads are running.',
      ),
    campaign_id: wholeAccount,
    sitelinks,
  }),
  z.object({
    type: z
      .literal('add_callouts')
      .describe(
        'Short phrases under the ads, which are not links. They can show as soon as this is published, if the ads are running.',
      ),
    campaign_id: wholeAccount,
    callouts,
  }),
  z.object({
    type: z
      .literal('remove_ad_extra')
      .describe(
        'Stops showing a sitelink or callout. To edit one, remove it and add the new one in the same draft.',
      ),
    campaign_id: id
      .optional()
      .describe('Left out, it removes one that was added to the whole ad account'),
    asset_id: id.describe('From list_ad_extras'),
    kind: z.enum(['SITELINK', 'CALLOUT']),
  }),
  z.object({
    type: z
      .literal('create_ad_group')
      .describe('With its keywords and first ad. The ad group starts paused.'),
    campaign_id: id,
    ...newAdGroup,
  }),
  z.object({
    type: z
      .literal('create_search_campaign')
      .describe(
        'With its budget, locations, ad groups, keywords and ads. The campaign starts paused, and turning it on starts all of it.',
      ),
    name: z.string().min(1).max(255),
    daily_budget: money,
    bidding,
    location_ids: locationIds,
    negative_keywords: keywords.optional(),
    sitelinks: sitelinks.optional(),
    callouts: callouts.optional(),
    ad_groups: z.array(z.object(newAdGroup)).min(1).max(10),
    eu_political_ads: z
      .boolean()
      .describe(
        'Whether it has political ads for the EU, which Google requires advertisers to declare. Ask the person if it is not obvious.',
      ),
  }),
]);
export type Change = z.infer<typeof change>;
