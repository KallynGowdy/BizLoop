import { canChange, type Group, parseRoles, type Role } from './roles.ts';

export interface Person {
  email: string;
  role: Role;
  /** Whether they can change things in this Worker. If not, they can only read. */
  canChange: boolean;
}

/**
 * Who is making a request, or the response that refuses it. `group` says which roles can
 * change things in this Worker, and `roles` is its `ROLES` secret.
 *
 * Cloudflare Access does the signing in. `ctx.access` is set by the Workers
 * runtime, not by a header, and only once Access has let the request through. So a
 * Worker that's deployed without Access refuses everyone instead of being open, and so
 * does one without roles.
 */
export async function authenticate(
  request: Request,
  ctx: ExecutionContext,
  group: Group,
  roles: string | undefined,
): Promise<Person | Response> {
  // Access also accepts a cookie, so another site could send requests with it. MCP
  // clients that aren't browsers don't send an Origin.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== new URL(request.url).origin) {
    return refuse('Requests from other sites are not allowed');
  }
  if (!ctx.access) {
    return refuse('This Worker must be protected by Cloudflare Access. See docs/setup.md');
  }
  if (!roles) return refuse("Nobody has a role yet, because ROLES isn't set. See docs/setup.md");
  let known: Map<string, Role>;
  try {
    known = parseRoles(roles);
  } catch (error) {
    return refuse(error instanceof Error ? error.message : "ROLES can't be read");
  }
  const identity = await ctx.access.getIdentity();
  const email = identity?.email?.toLowerCase();
  const role = email && known.get(email);
  if (!role) {
    return refuse(`${email ?? 'Someone without an email'} has no role here. Ask the owner for one`);
  }
  return { email, role, canChange: canChange(role, group) };
}

/** Refuses a page or upload that changes things. Tools are handled by `mcpServer`. */
export function refuseReader(person: Person): Response | null {
  return person.canChange ? null : refuse(`Your role (${person.role}) can only read here`);
}

function refuse(reason: string): Response {
  return new Response(reason, { status: 403 });
}
