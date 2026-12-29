import type { Env } from './env.ts';
import { type Area, forEachArea, isRole, type Person, parseEmail, ROLES } from './roles.ts';

/**
 * Who is opening a page under `/app`, or the response that refuses them.
 *
 * Cloudflare Access does the signing in. `ctx.access` is set by the Workers runtime, not
 * by a header, and only once Access has let the request through. So without Access these
 * pages refuse everyone instead of being open. Apps can't be connected without them either.
 */
export async function signedIn(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Person | Response> {
  // Access also accepts a cookie, so another site could send requests with it.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) {
    return refuse('Requests from other sites are not allowed');
  }
  if (!ctx.access) {
    return refuse('This page must be protected by Cloudflare Access. See docs/setup.md');
  }
  const person = await findPerson(env, (await ctx.access.getIdentity())?.email);
  return typeof person === 'string' ? refuse(person) : person;
}

/**
 * Finds a person's role, or says why they have none. It's looked up for each request, so a change
 * counts right away.
 */
export async function findPerson(
  env: { DB: D1Database; AREAS: string },
  written: string | undefined,
): Promise<Person | string> {
  const email = parseEmail(written);
  if (!email) return 'Someone without an email has no role here';
  const role = await env.DB.prepare('SELECT role FROM people WHERE email = ?')
    .bind(email)
    .first<string>('role');
  if (!isRole(role)) {
    return (await env.DB.prepare('SELECT 1 FROM people').first())
      ? `${email} has no role here. Ask an owner for one`
      : 'Nobody has a role yet. Add the first owner with "npm run owner". See docs/setup.md';
  }
  const used = env.AREAS.split(',').map((area) => area.trim());
  const changes: readonly Area[] = ROLES[role];
  return {
    email,
    role,
    access: forEachArea((area) => {
      if (!used.includes(area)) return 'none';
      return changes.includes(area) ? 'write' : 'read';
    }),
  };
}

export function refuse(reason: string): Response {
  return new Response(reason, { status: 403 });
}
