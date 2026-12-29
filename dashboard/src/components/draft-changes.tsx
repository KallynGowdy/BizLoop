import type { ReactNode } from 'react';
import { dashed, micros, statusName } from '@/lib/format';
import type { Change } from '../../../src/google-ads/change-types.ts';

/** What Google had when it was drafted. Publishing is refused if this isn't so any more. */
interface Before {
  campaign?: { name?: string; status?: string };
  campaignBudget?: {
    amountMicros?: string;
    explicitlyShared?: boolean;
    referenceCount?: string;
  };
  customer?: { currencyCode?: string };
  adGroup?: { name?: string; status?: string };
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

/** Without a default, so a new kind of change can't be left out here. */
function describe(change: Change, before: Before): ReactNode {
  const campaign = `campaign “${before.campaign?.name ?? 'unknown'}”`;
  const adGroup = `ad group “${before.adGroup?.name ?? 'unknown'}” in ${campaign}`;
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
      const currency = before.customer?.currencyCode;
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
          <ul className="list-disc pl-5">
            {change.keywords.map(({ text, match }) => (
              <li key={`${match} ${text}`}>
                {text} <span className="text-muted-foreground">({match.toLowerCase()} match)</span>
              </li>
            ))}
          </ul>
        </>
      );
    case 'create_search_ad':
      return (
        <>
          <p>New ad in {adGroup}. It starts paused.</p>
          <Lines name="Links" to={change.final_urls} />
          <Lines name="Headlines" to={change.headlines.map(drafted)} />
          <Lines name="Descriptions" to={change.descriptions.map(drafted)} />
          {change.path1 && <Lines name="Path" to={[path(change)]} />}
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
