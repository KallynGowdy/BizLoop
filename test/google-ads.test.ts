import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { callTool, mockFetch } from './helpers.ts';

const CUSTOMER = '1234567890';
type Sent = Record<string, unknown>;

/** A made-up ad account with one campaign, whose changes are recorded. */
class FakeGoogle {
  requests: { path: string; body: Sent; headers: Headers }[] = [];
  campaign: Sent = {
    campaign: { id: '7', name: 'Brand', status: 'PAUSED' },
    campaignBudget: {
      resourceName: `customers/${CUSTOMER}/campaignBudgets/70`,
      amountMicros: '5000000',
      period: 'DAILY',
      explicitlyShared: false,
      referenceCount: '1',
    },
  };
  label = 'PENDING';
  pages = 1;
  tokens = 0;
  answerMutate: (validateOnly: boolean) => unknown = (validateOnly) =>
    validateOnly
      ? {}
      : { mutateOperationResponses: [{ campaignResult: { resourceName: 'customers/1/x/7' } }] };

  constructor() {
    mockFetch((url, init) => {
      if (url.href === 'https://oauth2.googleapis.com/token') {
        this.tokens++;
        return { access_token: 'access-1', expires_in: 3599 };
      }
      expect(url.origin).toBe('https://googleads.googleapis.com');
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer access-1');
      expect(headers.has('developer-token')).toBe(false);
      const body = init.body ? JSON.parse(String(init.body)) : {};
      const path = url.pathname.replace('/v26/', '');
      this.requests.push({ path, body, headers });
      if (path.endsWith(':mutate')) return this.answerMutate(body.validateOnly);
      if (path === 'customers:listAccessibleCustomers') {
        return { resourceNames: [`customers/${CUSTOMER}`] };
      }
      const page = Number(body.pageToken ?? 1);
      return {
        results: [this.row(body.query)],
        ...(page < this.pages && { nextPageToken: String(page + 1) }),
      };
    });
  }

  get mutates() {
    return this.requests.filter((request) => request.path.endsWith(':mutate'));
  }

  private row(query: string): Sent {
    if (!query.includes('FROM ad_group_ad')) return this.campaign;
    const headlines = [{ text: 'Old', assetPerformanceLabel: this.label }];
    return { adGroupAd: { ad: { id: '9', responsiveSearchAd: { headlines } } } };
  }
}

let google: FakeGoogle;

beforeEach(() => {
  google = new FakeGoogle();
});

async function draft(...changes: Sent[]) {
  const args = { customer_id: '123-456-7890', summary: 'Test', changes };
  return JSON.parse(await callTool('draft_ad_changes', args));
}

const enable = { type: 'set_campaign_status', campaign_id: '7', status: 'ENABLED' };

const status = async (id: number) =>
  JSON.parse(await callTool('list_ad_drafts', { all: true })).find((d: Sent) => d.id === id)
    ?.status;

describe("another business's ad accounts", () => {
  const OTHER = '9999999999';
  const only = async (name: string, args: Sent, CUSTOMER_IDS: string) => {
    const before = env.CUSTOMER_IDS;
    env.CUSTOMER_IDS = CUSTOMER_IDS;
    try {
      return await callTool(name, args);
    } finally {
      env.CUSTOMER_IDS = before;
    }
  };

  it('are refused and left out, without asking Google', async () => {
    const { id } = await draft(enable);
    google.requests = [];
    const args = { customer_id: CUSTOMER, query: 'SELECT campaign.id FROM campaign' };
    const changes = { customer_id: CUSTOMER, summary: 'Test', changes: [enable] };
    await expect(only('query_ads', args, OTHER)).rejects.toThrow("isn't one of Test business's");
    await expect(only('draft_ad_changes', changes, OTHER)).rejects.toThrow("isn't one of");
    // It was drafted before the account was taken away.
    await expect(only('publish_ad_draft', { draft_id: id }, OTHER)).rejects.toThrow("isn't one of");
    expect(google.requests).toHaveLength(0);
    expect(JSON.parse(await only('list_ad_accounts', {}, OTHER)).direct).toEqual([]);
  });

  it("doesn't get in the way of the business's own", async () => {
    const ids = `999-999-9999, 123-456-7890`;
    expect(JSON.parse(await only('list_ad_accounts', {}, ids))).toEqual({
      business: 'Test business',
      direct: [CUSTOMER],
    });
    await only(
      'query_ads',
      { customer_id: CUSTOMER, query: 'SELECT campaign.id FROM campaign' },
      ids,
    );
  });
});

describe('reading', () => {
  it('reads pages until it has enough, with one access token', async () => {
    google.pages = 5;
    const args = { customer_id: CUSTOMER, query: 'SELECT campaign.id FROM campaign', limit: 3 };
    expect(JSON.parse(await callTool('query_ads', args))).toHaveLength(3);
    expect(google.requests).toHaveLength(3);
    await callTool('list_ad_accounts');
    expect(google.tokens).toBe(1);
  });

  it('explains what Google refused', async () => {
    google.answerMutate = () =>
      Response.json(
        {
          error: {
            message: 'Request contains an invalid argument.',
            details: [
              {
                errors: [
                  {
                    message: 'Too long.',
                    errorCode: { stringLengthError: 'TOO_LONG' },
                    trigger: { stringValue: 'A very long headline' },
                    location: {
                      fieldPathElements: [
                        { fieldName: 'mutate_operations', index: 0 },
                        { fieldName: 'create' },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        },
        { status: 400 },
      );
    await expect(draft(enable)).rejects.toThrow(
      'Too long. (TOO_LONG) at mutate_operations[0].create because of "A very long headline"',
    );
    expect(JSON.parse(await callTool('list_ad_drafts'))).toEqual([]);
  });
});

describe('signing in to Google', () => {
  const query = { customer_id: CUSTOMER, query: 'SELECT campaign.id FROM campaign' };
  const token = (answer: () => unknown) =>
    mockFetch((url) => {
      if (url.host === 'oauth2.googleapis.com') return answer();
      return Response.json({ error: { message: 'Expired' } }, { status: 401 });
    });

  it('asks for a new token after Google refuses the old one', async () => {
    let tokens = 0;
    token(() => ({ access_token: `access-${++tokens}`, expires_in: 3599 }));
    await expect(callTool('query_ads', query)).rejects.toThrow('Expired');
    await expect(callTool('query_ads', query)).rejects.toThrow('Expired');
    expect(tokens).toBe(2);
  });

  it('says what to do once the sign-in has expired', async () => {
    token(() => Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await expect(callTool('query_ads', query)).rejects.toThrow('Run the sign-in again');
    token(() => Response.json({ error: 'invalid_client' }, { status: 401 }));
    await expect(callTool('query_ads', query)).rejects.toThrow('(invalid_client)');
  });
});

describe('reading ads and campaigns', () => {
  const sent = () => String(google.requests.at(-1)?.body.query).replace(/\s+/g, ' ');

  it('asks for the dates and campaign given', async () => {
    await callTool('campaign_performance', {
      customer_id: CUSTOMER,
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(sent()).toContain("BETWEEN '2026-01-01' AND '2026-01-31'");
    await callTool('list_ads', { customer_id: CUSTOMER, campaign_id: '7' });
    expect(sent()).toMatch(/status != 'REMOVED' AND campaign\.id = 7$/);
    await callTool('list_ads', { customer_id: CUSTOMER });
    expect(sent()).not.toContain('campaign.id =');
  });

  it('refuses anything that could change the query', async () => {
    const evil = "7' OR 1";
    const dates = { from: '2026-01-01', to: '2026-01-31' };
    for (const [name, args] of [
      ['campaign_performance', { ...dates, to: evil }],
      ['list_ads', { campaign_id: evil }],
      ['find_ad_fields', { prefix: "x' OR" }],
      ['list_ads', { customer_id: evil }],
    ] as const) {
      await expect(callTool(name, { customer_id: CUSTOMER, ...args })).rejects.toThrow();
    }
    expect(google.requests).toEqual([]);
  });
});

describe('drafts', () => {
  it('only checks a draft with Google, and changes the account when published', async () => {
    const { id, before } = await draft(enable);
    expect(before).toEqual([google.campaign]);
    expect(google.mutates.map((request) => request.body.validateOnly)).toEqual([true]);

    await callTool('publish_ad_draft', { draft_id: id });
    const [checked, published] = google.mutates;
    expect(published?.body).toEqual({ ...checked?.body, validateOnly: false });
    expect(published?.body.mutateOperations).toEqual([
      {
        campaignOperation: {
          updateMask: 'status',
          update: { resourceName: `customers/${CUSTOMER}/campaigns/7`, status: 'ENABLED' },
        },
      },
    ]);
    expect(await status(id)).toBe('published');
    const log = await env.DB.prepare('SELECT who, action FROM changes').all();
    expect(log.results).toEqual([{ who: 'owner@example.com', action: 'publish_ad_draft' }]);
  });

  it('publishes a draft only once', async () => {
    const { id } = await draft(enable);
    const publish = () => callTool('publish_ad_draft', { draft_id: id });
    const results = await Promise.allSettled([publish(), publish()]);
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(publish()).rejects.toThrow("can't be published: published");
    expect(google.mutates).toHaveLength(2);
  });

  it('refuses to publish if the account has changed since', async () => {
    const { id } = await draft(enable);
    google.campaign = { ...google.campaign, campaign: { id: '7', name: 'Renamed' } };
    await expect(callTool('publish_ad_draft', { draft_id: id })).rejects.toThrow('has changed');
    expect(google.mutates).toHaveLength(1);
    await callTool('discard_ad_draft', { draft_id: id });
    await expect(callTool('publish_ad_draft', { draft_id: id })).rejects.toThrow('discarded');
  });

  it("ignores Google's own ratings when checking for changes", async () => {
    const { id } = await draft({
      type: 'update_search_ad',
      ad_id: '9',
      final_urls: ['https://example.com/'],
      descriptions: [{ text: 'One' }, { text: 'Two', pinned: 'DESCRIPTION_1' }],
    });
    google.label = 'BEST';
    await callTool('publish_ad_draft', { draft_id: id });
    expect(google.mutates[1]?.body.mutateOperations).toEqual([
      {
        adOperation: {
          updateMask: 'finalUrls,responsiveSearchAd.descriptions',
          update: {
            resourceName: `customers/${CUSTOMER}/ads/9`,
            finalUrls: ['https://example.com/'],
            responsiveSearchAd: {
              descriptions: [{ text: 'One' }, { text: 'Two', pinnedField: 'DESCRIPTION_1' }],
            },
          },
        },
      },
    ]);
  });

  it('says so when it cannot tell whether a draft was published', async () => {
    const { id } = await draft(enable);
    google.answerMutate = () => new Response('', { status: 503 });
    await expect(callTool('publish_ad_draft', { draft_id: id })).rejects.toThrow('may or may not');
    // One to check it and one to publish it, without a retry.
    expect(google.mutates).toHaveLength(2);
    expect(await status(id)).toBe('unknown');
  });

  it('knows that a refused draft was not published', async () => {
    const { id } = await draft(enable);
    google.answerMutate = () => Response.json({ error: { message: 'No' } }, { status: 403 });
    await expect(callTool('publish_ad_draft', { draft_id: id })).rejects.toThrow(
      'Nothing was published. Google Ads: No',
    );
    expect(await status(id)).toBe('failed');
  });

  it('creates new ads paused', async () => {
    const text = (value: string) => ({ text: value });
    await draft({
      type: 'create_search_ad',
      ad_group_id: '8',
      final_urls: ['https://example.com/'],
      headlines: ['A', 'B', '{KeyWord:Some long default text}'].map(text),
      descriptions: ['One', 'Two'].map(text),
    });
    const [operation] = (google.mutates[0]?.body.mutateOperations ?? []) as Sent[];
    expect(operation).toMatchObject({ adGroupAdOperation: { create: { status: 'PAUSED' } } });
  });
});

describe('budgets', () => {
  const budget = (amount: number) => ({ type: 'set_daily_budget', campaign_id: '7', amount });

  it('converts to millionths exactly', async () => {
    await draft(budget(19.99));
    expect(google.mutates[0]?.body.mutateOperations).toMatchObject([
      {
        campaignBudgetOperation: {
          updateMask: 'amountMicros',
          update: { amountMicros: '19990000' },
        },
      },
    ]);
  });

  it('refuses one over the limit', async () => {
    await draft(budget(100));
    await expect(draft(budget(100.01))).rejects.toThrow('over the limit of 100');
    expect(google.mutates).toHaveLength(1);
  });
});
