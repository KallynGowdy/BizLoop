import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { type Draft, DraftChanges } from '@/components/draft-changes';
import { change } from '../../src/google-ads/change-types.ts';
import { FakeWorker, open } from './helpers.tsx';

const draft = (changes: unknown[], before: unknown[]): Draft => ({
  id: 5,
  customer_id: '1234567890',
  summary: 'Harmless',
  status: 'draft',
  created_at: '2026-12-28T10:00:00Z',
  created_by: 'marketing@example.com',
  changes: changes.map((item) => change.parse(item)),
  before: before as Draft['before'],
});

/** What a person reads about one change. */
function shown(item: unknown, before: object = {}): string {
  const { container } = render(<DraftChanges draft={draft([item], [before])} />);
  const text = container.querySelector('li')?.textContent ?? '';
  cleanup();
  return text;
}

const customer = { currencyCode: 'USD' };
const campaign = { name: 'Brand', status: 'ENABLED' };
const adGroup = { name: 'Shoes', cpcBidMicros: '1000000' };
const place = { ad_group_id: '8', criterion_id: '9' };
const red = [{ text: 'red shoes', match: 'PHRASE' }];
const texts = (...all: string[]) => all.map((text) => ({ text }));
const ad = {
  final_urls: ['https://shop.example/'],
  headlines: texts('One', 'Two', 'Three'),
  descriptions: texts('First', 'Second'),
};

describe('what a draft would do', () => {
  it('names money, and what it was before', () => {
    const budget = { amountMicros: '5000000' };
    expect(
      shown(
        { type: 'set_daily_budget', campaign_id: '7', amount: 20.5 },
        { customer, campaign, campaignBudget: budget },
      ),
    ).toMatch(/Brand.*\$5\.00.*\$20\.50/);
    expect(
      shown(
        { type: 'set_daily_budget', campaign_id: '7', amount: 20.5 },
        { customer, campaign, campaignBudget: { ...budget, explicitlyShared: true } },
      ),
    ).toMatch(/share/);
    expect(
      shown(
        { type: 'set_max_cpc', ad_group_id: '8', amount: 1.15 },
        { customer, campaign, adGroup },
      ),
    ).toMatch(/Shoes.*\$1\.00.*\$1\.15/);
    expect(
      shown(
        {
          type: 'set_bidding',
          campaign_id: '7',
          bidding: { strategy: 'maximize_conversions', target_cpa: 15 },
        },
        {
          customer,
          campaign: {
            ...campaign,
            biddingStrategyType: 'TARGET_SPEND',
            targetSpend: { cpcBidCeilingMicros: '2000000' },
          },
        },
      ),
    ).toMatch(/clicks.*at most \$2\.00.*conversions.*around \$15\.00/);
  });

  it('tells a keyword from one that is excluded', () => {
    const add = { type: 'add_keywords', ad_group_id: '8', keywords: red };
    const wanted = shown(add, { campaign, adGroup });
    const excluded = shown({ ...add, negative: true }, { campaign, adGroup });
    expect(wanted).toContain('red shoes (phrase match)');
    expect(excluded).toContain('red shoes (phrase match)');
    expect(excluded).not.toBe(wanted);
    const adGroupCriterion = { negative: true, keyword: { text: 'free', matchType: 'BROAD' } };
    expect(
      shown({ type: 'remove_keyword', ...place }, { campaign, adGroup, adGroupCriterion }),
    ).toMatch(/Remove the negative keyword “free \(broad match\)”/);
  });

  it('warns that removing the last location shows ads everywhere', () => {
    const remove = { type: 'remove_from_campaign', campaign_id: '7', criterion_id: '5' };
    const criterion = { type: 'LOCATION', displayName: 'Springfield' };
    const warning = 'its ads will show everywhere';
    expect(shown(remove, { campaign, campaignCriterion: criterion })).toContain(warning);
    expect(
      shown(remove, { campaign, campaignCriterion: { ...criterion, negative: true } }),
    ).not.toContain(warning);
  });

  it('names places, and shows an ID if a name is missing', () => {
    const add = { type: 'add_locations', campaign_id: '7', location_ids: ['1', '2'] };
    const locations = [{ id: '1', name: 'Springfield' }];
    const text = shown(add, { campaign, locations });
    expect(text).toContain('Springfield');
    expect(text).toContain('Location 2');
    expect(shown({ ...add, exclude: true }, { campaign, locations })).toContain('Stop showing');
  });

  it('says when links or callouts are for every campaign', () => {
    const everywhere = 'every campaign in the ad account';
    for (const extra of [
      { type: 'add_callouts', callouts: ['Free returns'] },
      { type: 'add_sitelinks', sitelinks: [{ text: 'Hours', url: 'https://shop.example/hours' }] },
      { type: 'remove_ad_extra', asset_id: '4', kind: 'CALLOUT' },
    ]) {
      expect(shown(extra, { campaign })).toContain(everywhere);
      expect(shown({ ...extra, campaign_id: '7' }, { campaign })).toContain('campaign “Brand”');
      expect(shown({ ...extra, campaign_id: '7' }, { campaign })).not.toContain(everywhere);
    }
  });

  it('shows everything in a new campaign', () => {
    const text = shown(
      {
        type: 'create_search_campaign',
        name: 'Spring',
        daily_budget: 20.5,
        bidding: { strategy: 'maximize_clicks', max_cpc: 2 },
        location_ids: ['1'],
        negative_keywords: [{ text: 'free', match: 'BROAD' }],
        sitelinks: [{ text: 'Hours', url: 'https://shop.example/hours' }],
        callouts: ['Made nearby'],
        ad_groups: [{ name: 'Shoes', keywords: red, ad }],
        eu_political_ads: false,
      },
      { customer, locations: [{ id: '1', name: 'Springfield' }] },
    );
    for (const part of [
      'Spring',
      'starts paused',
      '$20.50',
      'at most $2.00',
      'Springfield',
      'free (broad match)',
      'Hours → https://shop.example/hours',
      'Made nearby',
      'Shoes',
      'red shoes (phrase match)',
      'https://shop.example/',
      'Three',
      'Second',
      'no political ads',
    ]) {
      expect(text).toContain(part);
    }
  });
});

describe('publishing', () => {
  const pause = { type: 'set_campaign_status', campaign_id: '7', status: 'PAUSED' };

  function worker(role: string) {
    const made = new FakeWorker(role);
    let drafts = [draft([pause], [{ campaign }])];
    made.tools.list_ad_drafts = () => drafts;
    made.tools.publish_ad_draft = () => {
      drafts = [];
      return 'Published';
    };
    return made;
  }

  async function publish() {
    const user = open('/ads');
    await user.click(await screen.findByRole('button', { name: 'Publish draft 5' }));
    const dialog = await screen.findByRole('alertdialog');
    return { user, dialog };
  }

  it('asks first, showing the changes again', async () => {
    const google = worker('marketing');
    const { user, dialog } = await publish();
    expect(dialog.textContent).toContain('can spend money');
    expect(dialog.textContent).toContain('Brand');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(google.used('publish_ad_draft')).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Publish draft 5' }));
    const again = await screen.findByRole('alertdialog');
    await user.click(within(again).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText('Published draft 5.')).toBeTruthy();
    expect(google.used('publish_ad_draft')).toEqual([{ draft_id: 5 }]);
  });

  it('says it is not known whether it worked if the answer never arrives', async () => {
    const google = worker('owner');
    google.tools.publish_ad_draft = () => new Response('Timed out', { status: 504 });
    const { user, dialog } = await publish();
    await user.click(within(dialog).getByRole('button', { name: 'Publish' }));
    expect(await screen.findByText(/draft 5 may or may not have been published/)).toBeTruthy();
    await waitFor(() => expect(google.used('publish_ad_draft')).toHaveLength(1));
  });

  it('is not offered to someone who can only read ads', async () => {
    worker('accountant');
    open('/ads');
    expect(await screen.findByText(/Harmless/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /draft 5/ })).toBeNull();
  });
});
