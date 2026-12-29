/**
 * The email of the person making a request, or the response that refuses it.
 *
 * Cloudflare Access does the signing in. `ctx.access` is set by the Workers
 * runtime, not by a header, and only once Access has let the request through. So a
 * Worker that's deployed without Access refuses everyone instead of being open.
 */
export async function authenticate(
  request: Request,
  ctx: ExecutionContext,
): Promise<string | Response> {
  // Access also accepts a cookie, so another site could send requests with it. MCP
  // clients that aren't browsers don't send an Origin.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) {
    return new Response('Requests from other sites are not allowed', { status: 403 });
  }
  if (!ctx.access) {
    return new Response('This Worker must be protected by Cloudflare Access. See docs/setup.md', {
      status: 403,
    });
  }
  const identity = await ctx.access.getIdentity();
  return identity?.email ?? 'unknown';
}
