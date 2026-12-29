/**
 * Connects apps such as Claude with OAuth. A person signs in through Cloudflare Access,
 * chooses on our own page what the app can do, and the app gets a token for just that.
 */
import {
  AuthorizationError,
  CimdFetchError,
  OAuthAuthorizationServer,
  type OAuthHelpers,
  OAuthResourceServer,
} from '@cloudflare/workers-oauth-provider';
import { refuse } from './access.ts';
import type { Env } from './env.ts';
import { serveMcp } from './mcp.ts';
import { escapeHtml, page } from './page.ts';
import {
  AREAS,
  type Area,
  findPerson,
  forEachArea,
  limitTo,
  type Person,
  SCOPES,
  toScopes,
} from './roles.ts';

const LEVELS = { none: 'No access', read: 'Read', write: 'Read and change' } as const;

interface Connection {
  app: string;
  host: string;
}

/** Built for each address, because a token is only good for the address it was made for. */
function servers(origin: string) {
  const resource = `${origin}/mcp`;
  const authorization = new OAuthAuthorizationServer<Env>({
    issuer: origin,
    resources: [resource],
    authorizeEndpoint: `${origin}/app/authorize`,
    clientRegistrationEndpoint: `${origin}/oauth/register`,
    clientIdMetadataDocumentEnabled: true,
    scopesSupported: SCOPES,
  });
  const tools = new OAuthResourceServer<Env, { email: string }>({
    // It names no required scopes, because the person picks them and not the app.
    resourceMetadata: { resource, authorization_servers: [origin], resource_name: 'BizLoop' },
    validateToken: (env) => (audience, token) => authorization.validateToken(audience, token, env),
    handler: {
      fetch(request, env, ctx) {
        // Looked up each time, so a changed role counts right away.
        const person = findPerson(env, ctx.props.email);
        if (typeof person === 'string') return refuse(person);
        return serveMcp(request, env, person, limitTo(person.access, ctx.auth.scope));
      },
    },
  });
  return { authorization, tools };
}

/** Answers everything that apps use themselves: finding out how to sign in, tokens and MCP. */
export function serveApps(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  const { authorization, tools } = servers(origin);
  return pathname === '/mcp' || pathname.startsWith('/.well-known/oauth-protected-resource')
    ? tools.fetch(request, env, ctx)
    : authorization.fetch(request, env, ctx);
}

function helpers(request: Request, env: Env): OAuthHelpers {
  return servers(new URL(request.url).origin).authorization.getOAuthApi(env);
}

/** The page where a person chooses what an app can do. */
export async function authorize(request: Request, env: Env, person: Person): Promise<Response> {
  const oauth = helpers(request, env);
  try {
    if (request.method === 'POST') return await decide(request, env, person, oauth);
    const asked = await oauth.parseAuthRequest(request);
    const app = await oauth.describeConsent(asked);
    // Anyone can call their app "Claude", so where the access goes is what counts.
    const allowed = env.APP_HOSTS.split(',').map((host) => host.trim().toLowerCase());
    if (!allowed.includes(app.redirectIsLoopback ? 'localhost' : app.redirectHost.toLowerCase())) {
      return page(
        "This app can't be connected",
        `<p>It would send access to <strong>${escapeHtml(app.redirectHost)}</strong>, which isn't one of the sites that ${escapeHtml(env.BUSINESS)} allows. If you trust it, add it to <code>APP_HOSTS</code>. See docs/setup.md.</p>`,
        403,
      );
    }
    const { handle, headers } = await oauth.beginConsent(asked);
    const name = escapeHtml(app.clientName);
    const areas = (Object.keys(AREAS) as Area[]).filter((area) => person.access[area] !== 'none');
    return page(
      `Connect ${app.clientName} to ${env.BUSINESS}?`,
      `<p>You're signed in as ${escapeHtml(person.email)} (${person.role}). Access will be sent to <strong>${escapeHtml(app.redirectHost)}</strong>.</p>
${app.redirectIsLoopback ? '<p><strong>That is an app on your own computer.</strong> Continue only if you just started connecting it.</p>' : ''}
<form method="post" action="/app/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<p>What can ${name} do?</p>
${areas.map((area) => choices(area, person)).join('\n')}
<p><button name="decision" value="allow">Connect</button><button name="decision" value="deny">Cancel</button></p>
</form>`,
      200,
      headers,
    );
  } catch (error) {
    // Only the library knows whether it's safe to go back to the app.
    if (error instanceof AuthorizationError && error.redirectTo) {
      return Response.redirect(error.redirectTo, 302);
    }
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const reason =
        error instanceof AuthorizationError ? error.description : "The app couldn't be checked";
      return page(
        "That didn't work",
        `<p>${escapeHtml(reason)}</p><p>Go back to the app, and connect it again.</p>`,
        400,
      );
    }
    throw error;
  }
}

/** Read is chosen to begin with, so letting an app change things is always on purpose. */
function choices(area: Area, person: Person): string {
  const levels = (['none', 'read', 'write'] as const).filter(
    (level) => level !== 'write' || person.access[area] === 'write',
  );
  const inputs = levels.map(
    (level) =>
      `<label><input type="radio" name="${area}" value="${level}"${level === 'read' ? ' checked' : ''}> ${LEVELS[level]}</label>`,
  );
  return `<fieldset><legend>${AREAS[area]}</legend>${inputs.join('')}</fieldset>`;
}

async function decide(
  request: Request,
  env: Env,
  person: Person,
  oauth: OAuthHelpers,
): Promise<Response> {
  const form = await request.formData();
  const handle = String(form.get('handle'));
  if (form.get('decision') !== 'allow') {
    const { redirectTo, headers } = await oauth.denyConsent(request, handle);
    headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers });
  }
  const chosen = forEachArea((area) => {
    const level = form.get(area);
    return level === 'read' || level === 'write' ? level : 'none';
  });
  // The form could have been changed, so the role is applied again.
  const scope = toScopes(limitTo(person.access, toScopes(chosen)));
  if (!scope.length) {
    return page(
      'Nothing was chosen',
      `<p>Go back and choose what the app can do in ${escapeHtml(env.BUSINESS)}, or cancel.</p>`,
      400,
    );
  }
  const { request: approved, headers } = await oauth.approveConsent(request, handle, { scope });
  const app = await oauth.describeConsent(approved);
  const metadata: Connection = { app: app.clientName, host: app.redirectHost };
  const { redirectTo } = await oauth.completeAuthorization({
    request: approved,
    userId: await userId(person),
    metadata,
    scope,
    props: { email: person.email },
  });
  headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers });
}

/** The first page: the apps that a person has connected, and the other pages. */
export async function home(request: Request, env: Env, person: Person): Promise<Response> {
  const oauth = helpers(request, env);
  const id = await userId(person);
  if (request.method === 'POST') {
    const grant = (await request.formData()).get('disconnect');
    // The person's own ID is part of what's looked up, so this can't end someone else's.
    if (typeof grant === 'string') await oauth.revokeGrant(grant, id);
    return new Response(null, { status: 303, headers: { Location: '/app' } });
  }
  const { items } = await oauth.listUserGrants(id);
  const apps = items.map((grant) => {
    const { app, host } = grant.metadata as Connection;
    const now = limitTo(person.access, grant.scope);
    const can = (Object.keys(AREAS) as Area[])
      .filter((area) => now[area] !== 'none')
      .map((area) => `${AREAS[area]}: ${LEVELS[now[area]].toLowerCase()}`);
    const since = new Date(grant.createdAt * 1000).toISOString().slice(0, 10);
    return `<li><strong>${escapeHtml(app)}</strong> (${escapeHtml(host)}), since ${since}<br>${can.join(', ') || 'No access'}
<form method="post"><button name="disconnect" value="${escapeHtml(grant.id)}">Disconnect</button></form></li>`;
  });
  const links = [
    ...(person.access.ledger === 'write' ? ['<a href="/app/import">Add a bank export</a>'] : []),
    ...(person.access.ledger !== 'none'
      ? ['<a href="/app/ledger.beancount">Download the ledger</a>']
      : []),
  ];
  return page(
    env.BUSINESS,
    `<p>You're signed in as ${escapeHtml(person.email)} (${person.role}).</p>
<p>${links.join('<br>')}</p>
<h2>Your connected apps</h2>
${apps.length ? `<ul>${apps.join('\n')}</ul>` : '<p>None yet.</p>'}
<p>To connect one, give it this address: <code>${escapeHtml(new URL(request.url).origin)}/mcp</code></p>`,
  );
}

/** Part of every token, so it isn't the email itself. */
async function userId({ email }: Person): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(email));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
