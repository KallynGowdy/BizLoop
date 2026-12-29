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
    amount: z.number().positive().multipleOf(0.01).describe("In the ad account's currency"),
  }),
  z.object({
    type: z.literal('add_keywords'),
    ad_group_id: id,
    keywords: z
      .array(
        z.object({
          text: z.string().min(1).max(80),
          match: z.enum(['EXACT', 'PHRASE', 'BROAD']),
        }),
      )
      .min(1)
      .max(100),
    negative: z.boolean().default(false).describe('Keeps ads from showing for them'),
  }),
]);
export type Change = z.infer<typeof change>;
