import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Goal } from '../src/google-ads/goal-types.ts';
import { judge } from '../src/google-ads/goals.ts';
import { ask, callTool, mockFetch } from './helpers.ts';

const CUSTOMER = '1234567890';
let queries: string[];
let metrics: Record<string, unknown> | null;
let answer: () => unknown;

beforeEach(() => {
  queries = [];
  metrics = { costMicros: '250000000', clicks: '400', conversions: 12.5, conversionsValue: 1000 };
  answer = () => {
    const query = queries.at(-1) ?? '';
    if (query.includes('campaign.id = 404')) return {};
    if (query.includes('metrics.') && !metrics) return {};
    return {
      results: [
        {
          customer: { currencyCode: 'USD' },
          ...(query.includes('FROM campaign') && { campaign: { name: 'Brand' } }),
          ...(query.includes('metrics.') && { metrics }),
        },
      ],
    };
  };
  mockFetch((url, init) => {
    if (url.host === 'oauth2.googleapis.com') return { access_token: 'access-1', expires_in: 3599 };
    expect(url.pathname).toBe(`/v26/customers/${CUSTOMER}/googleAds:search`);
    queries.push(JSON.parse(String(init.body)).query);
    return answer();
  });
});

const set = async (goal: Record<string, unknown>): Promise<Goal> =>
  JSON.parse(await callTool('set_marketing_goal', { description: 'Grow', ...goal }));
const list = async (email = 'reader@example.com'): Promise<Goal[]> =>
  JSON.parse(await callTool('list_marketing_goals', {}, { email }));
const past = { from: '2026-01-01', to: '2026-01-31' };
const account = { customer_id: '123-456-7890' };

describe('marketing goals', () => {
  it('can be only words, which need nothing from Google', async () => {
    const goal = await set({ description: 'Be known for repairs' });
    expect(goal).toMatchObject({
      description: 'Be known for repairs',
      metric: null,
      progress: null,
    });
    expect(await list()).toEqual([goal]);
    expect(queries).toEqual([]);
  });

  it('come with results for the right account, campaign and dates', async () => {
    await set({ ...account, ...past, campaign_id: '7', metric: 'conversions', target: 20 });
    const [goal] = await list();
    expect(goal).toMatchObject({
      aim: 'at least',
      target: 20,
      customer_id: CUSTOMER,
      progress: { ...past, campaign: 'Brand', currency: 'USD', value: 12.5, status: 'missed' },
    });
    expect(queries.at(-1)).toContain('FROM campaign WHERE campaign.id = 7 AND');
    expect(queries.at(-1)).toContain("BETWEEN '2026-01-01' AND '2026-01-31'");
  });

  it('measure each metric', async () => {
    const value = async (metric: string) => {
      const { progress } = await set({ ...account, ...past, metric, target: 20 });
      return progress && 'value' in progress ? [progress.value, progress.status] : progress;
    };
    expect(await value('clicks')).toEqual([400, 'met']);
    expect(await value('spend')).toEqual([250, 'missed']);
    expect(await value('cost_per_conversion')).toEqual([20, 'met']);
    expect(await value('return_on_ad_spend')).toEqual([4, 'missed']);
    metrics = {};
    expect(await value('conversions')).toEqual([0, 'missed']);
    expect(await value('cost_per_conversion')).toEqual([null, 'no_data']);
    expect(await value('return_on_ad_spend')).toEqual([null, 'no_data']);
    // Google can leave out what had no results.
    metrics = null;
    expect(await value('clicks')).toEqual([0, 'missed']);
  });

  it('for each month are measured this month', async () => {
    const { progress } = await set({ ...account, metric: 'clicks', target: 1 });
    expect(progress).toMatchObject({ from: expect.stringMatching(/-01$/), status: 'met' });
  });

  it("that haven't started aren't measured", async () => {
    const { progress } = await set({
      ...account,
      from: '2999-01-01',
      to: '2999-02-01',
      metric: 'spend',
      target: 5,
    });
    expect(progress).toMatchObject({ value: null, status: 'not_started' });
    expect(queries.join()).not.toContain('metrics.');
  });

  it('are still listed when Google fails', async () => {
    await set({ ...account, metric: 'clicks', target: 5 });
    answer = () => new Response('{"error":{"message":"Not today"}}', { status: 403 });
    const [goal] = await list();
    expect(goal).toMatchObject({ target: 5, progress: { error: 'Google Ads: Not today' } });
  });

  it('are refused, and not saved, if something is missing or wrong', async () => {
    const metric = { metric: 'clicks', target: 5 };
    for (const [goal, reason] of [
      [{ ...account, metric: 'clicks' }, 'go together'],
      [{ from: '2026-01-01' }, 'go together'],
      [{ from: '2026-02-01', to: '2026-01-01' }, 'before'],
      [metric, 'which ad account'],
      [{ ...account, ...metric, campaign_id: '404' }, 'no campaign 404'],
      [{ ...account, campaign_id: '404' }, 'no campaign 404'],
      [{ id: 'missing' }, "There's no goal missing"],
    ] as const) {
      await expect(set(goal)).rejects.toThrow(reason);
    }
    await expect(set({ from: '2026-02-30', to: '2026-03-01' })).rejects.toThrow();
    expect(await list()).toEqual([]);
  });

  it('can be replaced and deleted, and each change is recorded', async () => {
    const { id } = await set({ ...account, metric: 'clicks', target: 5 });
    await set({ id, description: 'Only words now' });
    const goals = await list();
    expect(goals).toHaveLength(1);
    expect(goals[0]).toMatchObject({
      id,
      description: 'Only words now',
      metric: null,
      target: null,
    });
    await callTool('delete_marketing_goal', { id }, { email: 'marketing@example.com' });
    expect(await list()).toEqual([]);
    const { results } = await env.DB.prepare('SELECT who, action, area FROM changes').all();
    expect(results.at(-1)).toEqual({
      who: 'marketing@example.com',
      action: 'delete_marketing_goal',
      area: 'google-ads',
    });
    expect(results).toHaveLength(3);
  });

  it('stop at 20', async () => {
    for (let count = 0; count < 20; count++) await set({});
    await expect(set({})).rejects.toThrow('already 20 goals');
  });

  it('are what an app is told to start from', async () => {
    const { instructions } = await ask('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    expect(instructions).toContain('use list_marketing_goals');
    expect(instructions).toContain('never permission');
  });
});

describe('being on track', () => {
  const june = (day: string) => ({ from: '2026-06-01', to: '2026-06-30', today: `2026-06-${day}` });

  it('means an even pace for what adds up', () => {
    // After 15 whole days, half of it.
    expect(judge('conversions', 3000, 1500, june('16'))).toBe('on_track');
    expect(judge('conversions', 3000, 1499, june('16'))).toBe('off_track');
    expect(judge('conversions', 3000, 0, june('01'))).toBe('on_track');
    expect(judge('conversions', 3000, 3000, june('16'))).toBe('met');
    // Spending can use today too.
    expect(judge('spend', 3000, 1600, june('16'))).toBe('on_track');
    expect(judge('spend', 3000, 1601, june('16'))).toBe('off_track');
    expect(judge('spend', 3000, 3001, june('16'))).toBe('missed');
    expect(judge('spend', 3000, 3000, june('30'))).toBe('on_track');
  });

  it('means the target itself for the rest', () => {
    expect(judge('cost_per_conversion', 2000, 2000, june('02'))).toBe('on_track');
    expect(judge('cost_per_conversion', 2000, 2001, june('02'))).toBe('off_track');
    expect(judge('return_on_ad_spend', 400, 399, june('02'))).toBe('off_track');
  });
});
