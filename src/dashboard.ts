/** Serves the web dashboard, which is built from `dashboard/`, and what it asks for. */
import files from '../dist/dashboard.json';
import { refuse } from './access.ts';
import { connectedApps, disconnectApp } from './connect.ts';
import type { Me } from './dashboard-types.ts';
import type { Env } from './env.ts';
import { upload } from './ledger/upload.ts';
import { localDate } from './ledger/values.ts';
import { serveMcp } from './mcp.ts';
import { servePeople } from './people.ts';
import type { Person } from './roles.ts';

const FILES = new Map(Object.entries(files as Record<string, string>));
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
};

export function serveDashboard(pathname: string): Response {
  const name = pathname.replace(/^\/app\/?/, '');
  // The dashboard has its own pages, so any other address gets it too.
  const file = name.startsWith('assets/') ? name : 'index.html';
  const content = FILES.get(file);
  if (content === undefined) return new Response('Not found', { status: 404 });
  return new Response(content, {
    headers: {
      'Content-Type': TYPES[file.split('.').at(-1) ?? ''] ?? 'text/plain',
      // The names of the others change along with what's in them.
      'Cache-Control': file === 'index.html' ? 'no-store' : 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      // The chart library sets styles as it draws.
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; " +
        "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    },
  });
}

/** `person` has been signed in, and the request didn't come from another site. */
export async function dashboardApi(request: Request, env: Env, person: Person): Promise<Response> {
  const { origin, pathname } = new URL(request.url);
  if (/^\/app\/api\/people(\/|$)/.test(pathname)) return servePeople(request, env, person);
  switch (`${request.method} ${pathname.replace('/app/api/', '')}`) {
    case 'GET me': {
      const me: Me = {
        business: env.BUSINESS,
        email: person.email,
        role: person.role,
        access: person.access,
        today: localDate(new Date(), env.TIMEZONE),
        mcp_url: `${origin}/mcp`,
      };
      return Response.json(me, { headers: { 'Cache-Control': 'no-store' } });
    }
    // The same tools as an app gets, with everything that the person's role allows.
    case 'POST mcp':
      return serveMcp(request, env, person, person.access);
    case 'POST import':
      if (person.access.ledger !== 'write') {
        return refuse(`Your role (${person.role}) can't change the ledger`);
      }
      return upload(request, env, person.email);
    case 'GET apps':
      return Response.json(await connectedApps(request, env, person), {
        headers: { 'Cache-Control': 'no-store' },
      });
    case 'POST apps/disconnect': {
      const { id } = await request.json<{ id?: unknown }>();
      if (typeof id !== 'string') return new Response('Which app?', { status: 400 });
      await disconnectApp(request, env, person, id);
      return Response.json({});
    }
  }
  return new Response('Not found', { status: 404 });
}
