import type { Env } from './env.ts';
import { findPerson, type Person } from './roles.ts';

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
  const person = findPerson(env, (await ctx.access.getIdentity())?.email);
  return typeof person === 'string' ? refuse(person) : person;
}

export function refuse(reason: string): Response {
  return new Response(reason, { status: 403 });
}
