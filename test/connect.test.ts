/** Connects an app the way Claude does, from finding out how to sign in to using a tool. */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { context, mcpRequest, mcpResult, ORIGIN, post, send } from './helpers.ts';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a-made-up-code-verifier-that-is-at-least-43-characters';

async function register(redirect = CALLBACK, name = 'Claude'): Promise<string> {
  const response = await send(
    '/oauth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
      }),
    },
    context(null),
  );
  expect(response.status).toBe(201);
  return (await response.json<{ client_id: string }>()).client_id;
}

async function openPage(client: string, email: string, redirect = CALLBACK) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(VERIFIER));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: redirect,
    state: 'state-1',
    // Asks for everything, which shouldn't matter.
    scope: 'ledger:read ledger:write google-ads:read google-ads:write',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${ORIGIN}/mcp`,
  });
  const response = await send(`/app/authorize?${query}`, {}, context(email));
  return { response, html: await response.clone().text() };
}

async function choose(
  opened: Awaited<ReturnType<typeof openPage>>,
  email: string,
  choices: Record<string, string>,
) {
  const handle = /name="handle" value="([^"]+)"/.exec(opened.html)?.[1] ?? '';
  const cookie = (opened.response.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';
  return send(
    '/app/authorize',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: ORIGIN,
        Cookie: cookie,
      },
      body: new URLSearchParams({ handle, decision: 'allow', ...choices }).toString(),
    },
    context(email),
  );
}

async function connect(email: string, choices: Record<string, string>) {
  const client = await register();
  const chosen = await choose(await openPage(client, email), email, choices);
  expect(chosen.status).toBe(302);
  const back = new URL(chosen.headers.get('Location') ?? '');
  expect(back.origin + back.pathname).toBe(CALLBACK);
  expect(back.searchParams.get('state')).toBe('state-1');
  const response = await send(
    '/oauth/token',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: client,
        redirect_uri: CALLBACK,
        code: back.searchParams.get('code') ?? '',
        code_verifier: VERIFIER,
      }).toString(),
    },
    context(null),
  );
  expect(response.status).toBe(200);
  const token = await response.json<{ access_token: string; refresh_token?: string }>();
  // Without this, the person would have to connect the app again every hour.
  expect(token.refresh_token).toBeTruthy();
  return token.access_token;
}

/** Apps have a token, and never come through Access. */
async function call(token: string, method: string, params: object, settings = {}) {
  const init = mcpRequest(method, params);
  const headers = { ...(init.headers as object), Authorization: `Bearer ${token}` };
  return send('/mcp', { ...init, headers }, context(null), settings);
}

const tools = async (token: string, settings = {}): Promise<string[]> =>
  (await mcpResult(await call(token, 'tools/list', {}, settings))).tools.map(
    (tool: { name: string }) => tool.name,
  );

it('says how to connect, and refuses anyone without a token', async () => {
  // Being signed in to Access isn't enough.
  const refused = await send('/mcp', mcpRequest('tools/list', {}), context());
  expect(refused.status).toBe(401);
  expect(refused.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
  expect((await call('made-up', 'tools/list', {})).status).toBe(401);

  const about = await send('/.well-known/oauth-protected-resource/mcp', {}, context(null));
  expect(await about.json()).toMatchObject({
    resource: `${ORIGIN}/mcp`,
    authorization_servers: [ORIGIN],
  });
  const server = await send('/.well-known/oauth-authorization-server', {}, context(null));
  expect(await server.json()).toMatchObject({
    authorization_endpoint: `${ORIGIN}/app/authorize`,
    token_endpoint: `${ORIGIN}/oauth/token`,
    registration_endpoint: `${ORIGIN}/oauth/register`,
  });
});

describe('the page', () => {
  it('offers only what the role allows, and starts with reading', async () => {
    const { html, response } = await openPage(await register(), 'accountant@example.com');
    expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(html).toContain('Connect Claude to Test business?');
    expect(html).toContain('<strong>claude.ai</strong>');
    expect(html).toContain('name="ledger" value="write"');
    expect(html).toContain('name="google-ads" value="read" checked');
    expect(html).not.toContain('name="google-ads" value="write"');
    expect(html).not.toContain('value="write" checked');
  });

  it('refuses an app that would send access somewhere else, whatever it is called', async () => {
    const evil = 'https://evil.example/callback';
    const client = await register(evil, '<b>Claude</b>');
    const { response, html } = await openPage(client, 'owner@example.com', evil);
    expect(response.status).toBe(403);
    expect(html).toContain('evil.example');
    expect(html).not.toContain('name="handle"');
  });

  it("shows the app's name as text, and warns about apps on this computer", async () => {
    const local = 'http://localhost:4321/callback';
    const client = await register(local, '<script>alert(1)</script>');
    const { html } = await openPage(client, 'owner@example.com', local);
    expect(html).toContain('on your own computer');
    expect(html).not.toContain('<script>');
  });

  it('gives nothing if the person cancels, or chooses nothing', async () => {
    const email = 'owner@example.com';
    const client = await register();
    const cancelled = await choose(await openPage(client, email), email, { decision: 'deny' });
    const back = new URL(cancelled.headers.get('Location') ?? '');
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
    const none = { ledger: 'none', 'google-ads': 'none' };
    expect((await choose(await openPage(client, email), email, none)).status).toBe(400);
  });

  it('works only once, and only in the browser that opened it', async () => {
    const email = 'owner@example.com';
    const opened = await openPage(await register(), email);
    const elsewhere = { ...opened, response: new Response() };
    expect((await choose(elsewhere, email, { ledger: 'read' })).status).toBe(400);
    expect((await choose(opened, email, { ledger: 'read' })).status).toBe(302);
    expect((await choose(opened, email, { ledger: 'read' })).status).toBe(400);
  });
});

describe('a connected app', () => {
  it('can do what was chosen, and nothing else', async () => {
    const token = await connect('owner@example.com', { ledger: 'read', 'google-ads': 'none' });
    const names = await tools(token);
    expect(names).toContain('ledger_status');
    expect(names).not.toContain('add_transaction');
    expect(names).not.toContain('list_ads');
    const params = { name: 'delete_transaction', arguments: { id: 'x' } };
    await expect(mcpResult(await call(token, 'tools/call', params))).rejects.toThrow('disabled');
  });

  it("can't get more than the role, even with a form that was changed", async () => {
    const token = await connect('marketing@example.com', {
      ledger: 'write',
      'google-ads': 'write',
    });
    const names = await tools(token);
    expect(names).toContain('publish_ad_draft');
    expect(names).toContain('ledger_status');
    expect(names).not.toContain('add_transaction');
  });

  it('loses access as soon as the person does', async () => {
    const token = await connect('owner@example.com', { ledger: 'write' });
    expect(await tools(token)).toContain('add_transaction');
    // Someone else has to be an owner first.
    await post('people/add', { email: 'second@example.com', role: 'owner' });
    const owner = { email: 'owner@example.com' };
    await post('people/change', { ...owner, role: 'read-only' }, 'second@example.com');
    expect(await tools(token)).not.toContain('add_transaction');
    await post('people/remove', owner, 'second@example.com');
    expect((await call(token, 'tools/list', {})).status).not.toBe(200);
    // Being added back doesn't bring back what they had connected.
    await post('people/add', { ...owner, role: 'owner' }, 'second@example.com');
    expect((await call(token, 'tools/list', {})).status).toBe(401);
    expect(await (await send('/app/api/apps')).json()).toEqual([]);
  });

  it('records changes under the person who connected it', async () => {
    const token = await connect('accountant@example.com', { ledger: 'write' });
    const params = {
      name: 'open_account',
      arguments: { account: 'Expenses:Travel', tax_category: null },
    };
    await mcpResult(await call(token, 'tools/call', params));
    const change = await env.DB.prepare('SELECT who, action, area FROM changes').first();
    expect(change).toEqual({
      who: 'accountant@example.com',
      action: 'open_account',
      area: 'ledger',
    });
  });

  it('can be seen and disconnected, but only by the same person', async () => {
    const token = await connect('owner@example.com', { ledger: 'write', 'google-ads': 'read' });
    const [app, ...rest] = await (await send('/app/api/apps')).json<{ id: string }[]>();
    expect(rest).toEqual([]);
    expect(app).toMatchObject({
      name: 'Claude',
      host: 'claude.ai',
      access: { ledger: 'write', 'google-ads': 'read' },
      since: expect.stringContaining(new Date().toISOString().slice(0, 4)),
    });
    const other = context('reader@example.com');
    expect(await (await send('/app/api/apps', {}, other)).json()).toEqual([]);

    const disconnect = (ctx = context()) =>
      send(
        '/app/api/apps/disconnect',
        { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify({ id: app?.id }) },
        ctx,
      );
    await disconnect(other);
    expect((await call(token, 'tools/list', {})).status).toBe(200);
    expect((await disconnect()).status).toBe(200);
    expect((await call(token, 'tools/list', {})).status).toBe(401);
  });
});
