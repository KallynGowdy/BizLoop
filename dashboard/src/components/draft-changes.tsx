import type { ReactElement } from 'react';
import { dashed, micros, statusName } from '@/lib/format';
import type { Bidding, Change } from '../../../src/google-ads/change-types.ts';

/** What Google had when it was drafted. Publishing is refused if this isn't so any more. */
interface Before {
  campaign?: {
    name?: string;
    status?: string;
    biddingStrategyType?: string;
    targetSpend?: { cpcBidCeilingMicros?: string };
    maximizeConversions?: { targetCpaMicros?: string };
    targetCpa?: { targetCpaMicros?: string };
    maximizeConversionValue?: { targetRoas?: number };
    targetRoas?: { targetRoas?: number };
  };
  campaignCriterion?: {
    type?: string;
    negative?: boolean;
    displayName?: string;
    keyword?: GoogleKeyword;
  };
  adGroupCriterion?: {
    status?: string;
    negative?: boolean;
    cpcBidMicros?: string;
    keyword?: GoogleKeyword;
  };
  asset?: {
    finalUrls?: string[];
    sitelinkAsset?: { linkText?: string; description1?: string; description2?: string };
    calloutAsset?: { calloutText?: string };
  };
  locations?: { id: string; name: string }[];
  campaignBudget?: {
    amountMicros?: string;
    explicitlyShared?: boolean;
    referenceCount?: string;
  };
  customer?: { currencyCode?: string };
  adGroup?: { name?: string; status?: string; cpcBidMicros?: string };
  adGroupAd?: {
    status?: string;
    ad?: {
      finalUrls?: string[];
      responsiveSearchAd?: {
        headlines?: Asset[];
        descriptions?: Asset[];
        path1?: string;
        path2?: string;
      };
    };
  };
}
interface GoogleKeyword {
  text?: string;
  matchType?: string;
}
interface Asset {
  text?: string;
  pinnedField?: string;
}

export interface Draft {
  id: number;
  customer_id: string;
  summary: string;
  status: string;
  created_at: string;
  created_by: string;
  changes: Change[];
  before: Before[];
}

/**
 * Exactly what publishing a draft would do. The summary was written by whoever drafted it, so
 * it isn't enough to agree to.
 */
export function DraftChanges({ draft }: { draft: Draft }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="text-muted-foreground">In ad account {dashed(draft.customer_id)}:</div>
      <ul className="space-y-3">
        {draft.changes.map((change, index) => (
          <li key={index} className="space-y-2 border-l-2 pl-3 break-words">
            {describe(change, draft.before[index] ?? {})}
          </li>
        ))}
      </ul>
    </div>
  );
}

const EVERY_CAMPAIGN = 'every campaign in the ad account';

/** Always gives an element, so TypeScript refuses to leave a new kind of change out of this. */
function describe(change: Change, before: Before): ReactElement {
  const campaign = `campaign “${before.campaign?.name ?? 'unknown'}”`;
  const adGroup = `ad group “${before.adGroup?.name ?? 'unknown'}” in ${campaign}`;
  const currency = before.customer?.currencyCode;
  switch (change.type) {
    case 'set_campaign_status':
      return (
        <Status
          what={`Campaign “${before.campaign?.name ?? change.campaign_id}”`}
          from={before.campaign?.status}
          to={change.status}
        />
      );
    case 'set_ad_group_status':
      return <Status what={capital(adGroup)} from={before.adGroup?.status} to={change.status} />;
    case 'set_ad_status':
      return (
        <Status
          what={`Ad ${change.ad_id} in ${adGroup}`}
          from={before.adGroupAd?.status}
          to={change.status}
        />
      );
    case 'set_daily_budget': {
      const budget = before.campaignBudget;
      return (
        <>
          <p>Daily budget of {campaign}</p>
          <FromTo
            from={micros(budget?.amountMicros, currency)}
            to={micros(Math.round(change.amount * 1_000_000), currency)}
          />
          {(budget?.explicitlyShared || Number(budget?.referenceCount ?? 1) > 1) && (
            <p className="font-medium">
              This budget is shared, so it changes for every campaign that uses it.
            </p>
          )}
        </>
      );
    }
    case 'add_keywords':
      return (
        <>
          <p>
            {change.negative
              ? `Stop showing ads for these searches, in ${adGroup}`
              : `Show ads for these keywords, in ${adGroup}`}
          </p>
          <Bullets lines={change.keywords.map(keyword)} />
        </>
      );
    case 'set_keyword_status':
      return (
        <Status
          what={`Keyword “${saved(before.adGroupCriterion?.keyword)}” in ${adGroup}`}
          from={before.adGroupCriterion?.status}
          to={change.status}
        />
      );
    case 'remove_keyword':
      return (
        <p>
          Remove the {before.adGroupCriterion?.negative ? 'negative keyword' : 'keyword'} “
          {saved(before.adGroupCriterion?.keyword)}” from {adGroup}
        </p>
      );
    case 'set_max_cpc': {
      const own = before.adGroupCriterion?.cpcBidMicros;
      return (
        <>
          <p>
            The most to pay for a click,{' '}
            {change.criterion_id
              ? `for the keyword “${saved(before.adGroupCriterion?.keyword)}” in ${adGroup}`
              : `for ${adGroup}`}
          </p>
          <FromTo
            from={micros(own ?? before.adGroup?.cpcBidMicros, currency)}
            to={price(change.amount, currency)}
          />
        </>
      );
    }
    case 'add_campaign_negative_keywords':
      return (
        <>
          <p>Stop showing any ads for these searches, in {campaign}</p>
          <Bullets lines={change.keywords.map(keyword)} />
        </>
      );
    case 'add_locations':
      return (
        <>
          <p>
            {change.exclude ? 'Stop showing ads in these places' : 'Show ads in these places'}, for{' '}
            {campaign}
          </p>
          <Bullets lines={places(change.location_ids, before)} />
        </>
      );
    case 'remove_from_campaign': {
      const { type, negative, displayName, keyword: text } = before.campaignCriterion ?? {};
      const isLocation = type === 'LOCATION';
      return (
        <>
          <p>
            Remove the{' '}
            {negative ? (isLocation ? 'excluded location' : 'negative keyword') : 'location'} “
            {isLocation ? (displayName ?? change.criterion_id) : saved(text)}” from {campaign}
          </p>
          {isLocation && !negative && (
            <p className="font-medium">
              If it's the campaign's last location, its ads will show everywhere.
            </p>
          )}
        </>
      );
    }
    case 'add_sitelinks':
      return (
        <>
          <p>Add links under the ads in {change.campaign_id ? campaign : EVERY_CAMPAIGN}</p>
          <Bullets lines={change.sitelinks.map(sitelink)} />
          <p>They can show right away, if the ads are running.</p>
        </>
      );
    case 'add_callouts':
      return (
        <>
          <p>Add phrases under the ads in {change.campaign_id ? campaign : EVERY_CAMPAIGN}</p>
          <Bullets lines={change.callouts} />
          <p>They can show right away, if the ads are running.</p>
        </>
      );
    case 'remove_ad_extra': {
      const { finalUrls = [], sitelinkAsset: link, calloutAsset } = before.asset ?? {};
      return (
        <>
          <p>
            Remove this {change.kind === 'SITELINK' ? 'link' : 'phrase'} from under the ads in{' '}
            {change.campaign_id ? campaign : EVERY_CAMPAIGN}
          </p>
          <Bullets
            lines={[
              change.kind === 'SITELINK'
                ? sitelink({
                    text: link?.linkText ?? 'unknown',
                    url: finalUrls.join(', '),
                    descriptions: [link?.description1, link?.description2].filter(
                      (line) => line !== undefined,
                    ),
                  })
                : (calloutAsset?.calloutText ?? 'unknown'),
            ]}
          />
        </>
      );
    }
    case 'set_bidding':
      return (
        <>
          <p>How {campaign} bids</p>
          <FromTo from={currentBidding(before, currency)} to={bidding(change.bidding, currency)} />
        </>
      );
    case 'create_ad_group':
      return (
        <>
          <p>
            In {campaign}, which is {statusName(before.campaign?.status).toLowerCase()}:
          </p>
          <NewAdGroup adGroup={change} currency={currency} />
          <p>The ad group starts paused.</p>
        </>
      );
    case 'create_search_campaign':
      return (
        <>
          <p>
            New search campaign “{change.name}”. It starts paused, and turning it on starts
            everything in it.
          </p>
          <Bullets
            lines={[
              `Daily budget: ${price(change.daily_budget, currency)}`,
              `Bidding: ${bidding(change.bidding, currency)}`,
              'Shown on Google Search only, to people in the places below',
              change.eu_political_ads
                ? 'Declares that it has political ads for the EU'
                : 'Declares that it has no political ads for the EU',
            ]}
          />
          <Lines name="Places" to={places(change.location_ids, before)} />
          {change.negative_keywords && (
            <Lines name="Not shown for" to={change.negative_keywords.map(keyword)} />
          )}
          {change.sitelinks && (
            <Lines name="Links under the ads" to={change.sitelinks.map(sitelink)} />
          )}
          {change.callouts && <Lines name="Phrases under the ads" to={change.callouts} />}
          {change.ad_groups.map((adGroup, index) => (
            <NewAdGroup key={`${adGroup.name} ${index}`} adGroup={adGroup} currency={currency} />
          ))}
        </>
      );
    case 'create_search_ad':
      return (
        <>
          <p>New ad in {adGroup}. It starts paused.</p>
          <NewAd ad={change} />
        </>
      );
    case 'update_search_ad': {
      const ad = before.adGroupAd?.ad;
      const text = ad?.responsiveSearchAd;
      return (
        <>
          <p>
            Ad {change.ad_id} in {adGroup}
          </p>
          {change.final_urls && (
            <Lines name="Links" from={ad?.finalUrls ?? []} to={change.final_urls} />
          )}
          {change.headlines && (
            <Lines
              name="Headlines"
              from={(text?.headlines ?? []).map(current)}
              to={change.headlines.map(drafted)}
            />
          )}
          {change.descriptions && (
            <Lines
              name="Descriptions"
              from={(text?.descriptions ?? []).map(current)}
              to={change.descriptions.map(drafted)}
            />
          )}
          {(change.path1 !== undefined || change.path2 !== undefined) && (
            <div>
              <p className="text-muted-foreground">Path</p>
              <FromTo from={path(text ?? {})} to={path({ ...text, ...change })} />
            </div>
          )}
        </>
      );
    }
  }
}

type NewAdGroupGiven = Extract<Change, { type: 'create_search_campaign' }>['ad_groups'][number];

function NewAdGroup({
  adGroup,
  currency,
}: {
  adGroup: NewAdGroupGiven;
  currency: string | undefined;
}) {
  return (
    <div className="space-y-2 border-l-2 pl-3">
      <p>New ad group “{adGroup.name}”</p>
      {adGroup.max_cpc && <p>At most {price(adGroup.max_cpc, currency)} for a click</p>}
      <Lines name="Keywords" to={adGroup.keywords.map(keyword)} />
      <NewAd ad={adGroup.ad} />
    </div>
  );
}

function NewAd({ ad }: { ad: NewAdGroupGiven['ad'] }) {
  return (
    <>
      <Lines name="Links" to={ad.final_urls} />
      <Lines name="Headlines" to={ad.headlines.map(drafted)} />
      <Lines name="Descriptions" to={ad.descriptions.map(drafted)} />
      {ad.path1 && <Lines name="Path" to={[path(ad)]} />}
    </>
  );
}

function Bullets({ lines }: { lines: string[] }) {
  return (
    <ul className="list-disc pl-5">
      {lines.map((line, index) => (
        <li key={`${line} ${index}`}>{line}</li>
      ))}
    </ul>
  );
}

function keyword({ text, match }: { text: string; match: string }): string {
  return `${text} (${match.toLowerCase()} match)`;
}

type Sitelink = Extract<Change, { type: 'add_sitelinks' }>['sitelinks'][number];

function sitelink({ text, url, descriptions = [] }: Sitelink): string {
  return [`${text} → ${url}`, ...descriptions].join(' · ');
}

function saved({ text = 'unknown', matchType = 'unknown' }: GoogleKeyword = {}): string {
  return keyword({ text, match: matchType });
}

function places(ids: string[], { locations = [] }: Before): string[] {
  return ids.map((id) => locations.find((place) => place.id === id)?.name ?? `Location ${id}`);
}

function price(amount: number, currency: string | undefined): string {
  return micros(Math.round(amount * 1_000_000), currency);
}

function bidding(given: Bidding, currency: string | undefined): string {
  switch (given.strategy) {
    case 'maximize_clicks':
      return `As many clicks as possible${given.max_cpc ? `, at most ${price(given.max_cpc, currency)} each` : ''}`;
    case 'maximize_conversions':
      return `As many conversions as possible${given.target_cpa ? `, around ${price(given.target_cpa, currency)} each` : ''}`;
    case 'maximize_conversion_value':
      return `As much conversion value as possible${given.target_roas ? `, around ${given.target_roas} back for each 1 spent` : ''}`;
    case 'manual_cpc':
      return 'Set by hand';
  }
}

/** The same words for what Google has now, so that the two are easy to compare. */
function currentBidding({ campaign = {} }: Before, currency: string | undefined): string {
  const amount = (value: string | undefined) => (value ? Number(value) / 1_000_000 : undefined);
  switch (campaign.biddingStrategyType) {
    case 'TARGET_SPEND':
      return bidding(
        { strategy: 'maximize_clicks', max_cpc: amount(campaign.targetSpend?.cpcBidCeilingMicros) },
        currency,
      );
    case 'MAXIMIZE_CONVERSIONS':
    case 'TARGET_CPA':
      return bidding(
        {
          strategy: 'maximize_conversions',
          target_cpa: amount(
            campaign.maximizeConversions?.targetCpaMicros ?? campaign.targetCpa?.targetCpaMicros,
          ),
        },
        currency,
      );
    case 'MAXIMIZE_CONVERSION_VALUE':
    case 'TARGET_ROAS':
      return bidding(
        {
          strategy: 'maximize_conversion_value',
          target_roas:
            campaign.maximizeConversionValue?.targetRoas ?? campaign.targetRoas?.targetRoas,
        },
        currency,
      );
    case 'MANUAL_CPC':
      return bidding({ strategy: 'manual_cpc' }, currency);
    default:
      return (campaign.biddingStrategyType ?? 'Unknown').toLowerCase().replaceAll('_', ' ');
  }
}

function Status({ what, from, to }: { what: string; from: string | undefined; to: string }) {
  return (
    <>
      <p>{what}</p>
      <FromTo from={statusName(from)} to={statusName(to)} />
    </>
  );
}

function FromTo({ from, to }: { from: string; to: string }) {
  return (
    <p>
      <span className="text-muted-foreground">{from}</span> <span aria-hidden>→</span>
      <span className="sr-only">becomes</span> <span className="font-medium">{to}</span>
    </p>
  );
}

/** A list, with what would be added to it and removed from it if it's there already. */
function Lines({ name, from, to }: { name: string; from?: string[]; to: string[] }) {
  const lines = [
    ...to.map((line) => ({ line, mark: from && !from.includes(line) ? 'Added' : '' })),
    ...(from ?? []).filter((line) => !to.includes(line)).map((line) => ({ line, mark: 'Removed' })),
  ];
  return (
    <div>
      <p className="text-muted-foreground">{name}</p>
      <ul className="list-disc pl-5">
        {lines.map(({ line, mark }, index) => (
          <li key={`${mark} ${line} ${index}`}>
            {mark && <span className="font-medium">{mark}: </span>}
            {mark === 'Removed' ? <s className="text-muted-foreground">{line}</s> : line}
          </li>
        ))}
      </ul>
    </div>
  );
}

function drafted({ text, pinned }: { text: string; pinned?: string | undefined }): string {
  return current({ text, ...(pinned && { pinnedField: pinned }) });
}

function current({ text = '', pinnedField }: Asset): string {
  if (!pinnedField || pinnedField === 'UNSPECIFIED') return text;
  return `${text} (always ${pinnedField.toLowerCase().replace('_', ' ')})`;
}

function path({ path1, path2 }: { path1?: string | undefined; path2?: string | undefined }) {
  return [path1, path2].filter(Boolean).join(' / ') || 'None';
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
