import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { findPerson } from '../src/access.ts';
import { ask, callTool, context, listTools, mcpRequest, mcpResult, send } from './helpers.ts';

// If a test here fails because of a new tool, make sure that it really changes nothing.
const LEDGER = [
  'ledger_status',
  'list_accounts',
  'list_transactions',
  'summarize',
  'list_changes',
  'monthly_report',
  'tax_report',
  'list_rules',
  'list_stripe_accounts',
];
const ADS = [
  'list_ad_accounts',
  'campaign_performance',
  'list_ads',
  'query_ads',
  'find_ad_fields',
  'list_ad_drafts',
  'list_marketing_goals',
  'ad_results_over_time',
  'list_ad_groups',
  'list_keywords',
  'list_search_terms',
  'list_campaign_targeting',
  'list_ad_extras',
  'list_ad_recommendations',
  'list_ad_account_changes',
  'find_ad_locations',
  'find_keyword_ideas',
];
const CHANGE_ADS = [
  'draft_ad_changes',
  'publish_ad_draft',
  'discard_ad_draft',
  'set_marketing_goal',
  'delete_marketing_goal',
];
const as = (name: string, scopes?: string[]) => ({
  email: `${name}@example.com`,
  ...(scopes && { scopes }),
});

describe('roles', () => {
  it('let everyone read everything, and change only their own area', async () => {
    const all = await listTools(as('owner'));
    const changing = all.filter((name) => ![...LEDGER, ...ADS, ...CHANGE_ADS].includes(name));
    expect(all).toEqual([...LEDGER, ...ADS, ...CHANGE_ADS, ...changing].sort());
    expect(changing).toContain('add_transaction');
    expect(changing).toContain('connect_bank');
    expect(await listTools(as('accountant'))).toEqual([...LEDGER, ...ADS, ...changing].sort());
    expect(await listTools(as('marketing'))).toEqual([...LEDGER, ...ADS, ...CHANGE_ADS].sort());
    expect(await listTools(as('reader'))).toEqual([...LEDGER, ...ADS].sort());
  });

  it('refuse a tool that was left out, if an app calls it anyway', async () => {
    for (const [name, tool] of [
      ['reader', 'delete_transaction'],
      ['marketing', 'delete_transaction'],
      ['accountant', 'publish_ad_draft'],
    ] as const) {
      const args = tool === 'publish_ad_draft' ? { draft_id: 1 } : { id: 'x' };
      await expect(callTool(tool, args, as(name))).rejects.toThrow('disabled');
    }
  });

  it('are none if they are missing or unknown', async () => {
    expect(await findPerson(env, ' Owner@Example.com')).toMatchObject({
      email: 'owner@example.com',
      role: 'owner',
    });
    for (const email of [undefined, '', 'stranger@example.com']) {
      expect(await findPerson(env, email)).toContain('no role here');
    }
    for (const role of ['admin', 'toString', '']) {
      await env.DB.prepare("UPDATE people SET role = ? WHERE email = 'reader@example.com'")
        .bind(role)
        .run();
      expect(await findPerson(env, 'reader@example.com')).toContain('no role here');
    }
    await env.DB.exec('DELETE FROM people');
    expect(await findPerson(env, 'owner@example.com')).toContain('npm run owner');
  });
});

describe('an app', () => {
  it('gets only what the person chose, and never more than their role', async () => {
    expect(await listTools(as('owner', ['ledger:read']))).toEqual([...LEDGER].sort());
    expect(await listTools(as('owner', ['google-ads:read', 'google-ads:write']))).toEqual(
      [...ADS, ...CHANGE_ADS].sort(),
    );
    expect(await listTools(as('reader', ['ledger:read', 'ledger:write']))).toEqual(
      [...LEDGER].sort(),
    );
    // Changing includes reading, so this alone isn't something the page can give.
    expect(await listTools(as('owner', ['ledger:write']))).toEqual([]);
  });

  it('is told which business it is for, and why something is off', async () => {
    const about = async (name: string, scopes: string[], settings = {}) => {
      const params = {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      };
      return (await ask('initialize', params, as(name, scopes), settings)).instructions as string;
    };
    const chosen = await about('owner', ['ledger:read']);
    expect(chosen).toContain('only for the business named "Test business"');
    expect(chosen).toContain("You can only read this, because that's what the person chose");
    expect(chosen).toContain("You can't use this, because that's what the person chose");
    const role = await about('reader', ['ledger:read', 'google-ads:read']);
    expect(role).toContain("because of the person's role (read-only)");
    expect(await about('owner', ['ledger:read'], { AREAS: 'ledger' })).not.toContain('Google Ads');
  });

  it('has no tools for an area that the business does not use', async () => {
    expect(await listTools(as('reader'), { AREAS: 'google-ads' })).toEqual([...ADS].sort());
    const page = await send('/app/ledger.beancount', {}, context(), { AREAS: 'google-ads' });
    expect(page.status).toBe(403);
  });
});

describe('pages', () => {
  it('refuse everyone when Access is not in front', async () => {
    for (const path of [
      '/app',
      '/app/',
      '/app/authorize',
      '/app/api/import',
      '/app/api/people',
      '/app/ledger.beancount',
    ]) {
      expect((await send(path, {}, context(null))).status).toBe(403);
    }
  });

  it('refuse requests from other sites, which could carry an Access cookie', async () => {
    for (const path of [
      '/app/api/mcp',
      '/app/api/apps/disconnect',
      '/app/authorize',
      '/app/api/import',
      '/app/api/people/add',
    ]) {
      const headers = { Origin: 'https://evil.example' };
      expect((await send(path, { method: 'POST', headers })).status).toBe(403);
    }
  });

  it('refuse someone without a role, even if Access let them in', async () => {
    const response = await send('/app', {}, context('stranger@example.com'));
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('stranger@example.com has no role');
  });

  it('follow the role', async () => {
    for (const email of ['marketing@example.com', 'reader@example.com']) {
      const response = await send('/app/api/import', { method: 'POST' }, context(email));
      expect(response.status).toBe(403);
      expect((await send('/app/ledger.beancount', {}, context(email))).status).toBe(200);
    }
    // It gets as far as reading the file, and there isn't one.
    const accountant = context('accountant@example.com');
    const body = new FormData();
    const headers = { 'Content-Length': '1' };
    const response = await send('/app/api/import', { method: 'POST', body, headers }, accountant);
    expect(await response.text()).toBe('Choose an account and a file');
  });
});

describe('the dashboard', () => {
  it('is served with its files, and for its own pages', async () => {
    const html = await (await send('/app')).text();
    const script = /src="([^"]+\.js)"/.exec(html)?.[1] ?? '';
    const response = await send(script);
    expect(response.headers.get('Content-Type')).toContain('javascript');
    expect(await (await send('/app/transactions')).text()).toBe(html);
    expect((await send('/app/assets/missing.js')).status).toBe(404);
    expect((await send('/app/api/missing')).status).toBe(404);
  });

  it('uses the tools with the role of whoever is signed in', async () => {
    const tools = async (email: string) => {
      const response = await send('/app/api/mcp', mcpRequest('tools/list', {}), context(email));
      const { tools } = await mcpResult(response);
      return tools.map((tool: { name: string }) => tool.name).sort();
    };
    for (const name of ['owner', 'accountant', 'marketing', 'reader']) {
      expect(await tools(`${name}@example.com`)).toEqual(await listTools(as(name)));
    }
    const use = async (name: string, email: string) => {
      const args = { name, arguments: { draft_id: 1 } };
      return mcpResult(await send('/app/api/mcp', mcpRequest('tools/call', args), context(email)));
    };
    for (const name of ['publish_ad_draft', 'discard_ad_draft']) {
      for (const email of ['accountant@example.com', 'reader@example.com']) {
        await expect(use(name, email)).rejects.toThrow('disabled');
      }
      const { isError, content } = await use(name, 'marketing@example.com');
      expect(isError).toBe(true);
      expect(content[0].text).toContain("There's no draft 1");
    }
    const me = await send('/app/api/me', {}, context('reader@example.com'));
    expect(await me.json()).toMatchObject({
      business: 'Test business',
      role: 'read-only',
      access: { ledger: 'read', 'google-ads': 'read' },
    });
  });
});
