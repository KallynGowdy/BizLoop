/**
 * Who has which role. Only an owner can see or change this, and only in the dashboard. It's never
 * a tool, so that no app can give anyone access, whatever it was told or has read.
 */
import { refuse } from './access.ts';
import { logChange } from './changes.ts';
import { disconnectAll } from './connect.ts';
import type { PersonWithRole, RoleChange, RoleHistory } from './dashboard-types.ts';
import type { Env } from './env.ts';
import { isRole, type Person, parseEmail } from './roles.ts';

const HISTORY_PAGE = 20;

/** Answers `/app/api/people`, and what's under it. */
export async function servePeople(request: Request, env: Env, owner: Person): Promise<Response> {
  if (owner.role !== 'owner') return refuse('Only an owner can see or change who has a role');
  const { pathname, searchParams } = new URL(request.url);
  const action = `${request.method} ${pathname.replace('/app/api/', '')}`;
  if (action === 'GET people') {
    const { results } = await env.DB.prepare(
      'SELECT email, role, changed_at, changed_by FROM people ORDER BY email',
    ).all<PersonWithRole>();
    return Response.json(results, { headers: { 'Cache-Control': 'no-store' } });
  }
  if (action === 'GET people/history') {
    // The ID of the oldest change that's already shown.
    const before = Number(searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before)) return new Response('Before which?', { status: 400 });
    return Response.json(await readHistory(env.DB, before), {
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  if (!['POST people/add', 'POST people/change', 'POST people/remove'].includes(action)) {
    return new Response('Not found', { status: 404 });
  }

  const given = await request.json<{ email?: unknown; role?: unknown }>();
  const email = parseEmail(given.email);
  if (!email) return new Response("That isn't an email address", { status: 400 });
  // This also means that there's always an owner left.
  if (email === owner.email) {
    return new Response('Only another owner can change your own role', { status: 400 });
  }
  const before = await env.DB.prepare('SELECT role FROM people WHERE email = ?')
    .bind(email)
    .first<string>('role');
  if (action === 'POST people/add' && before !== null) {
    return new Response(`${email} already has a role. Change it in the list`, { status: 409 });
  }
  if (action !== 'POST people/add' && before === null) {
    return new Response(`${email} has no role here any more`, { status: 404 });
  }

  const log = (name: string, details: object) =>
    logChange(env.DB, owner.email, name, { email, ...details }, 'people');
  if (action === 'POST people/remove') {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM people WHERE email = ?').bind(email),
      log('remove_person', { before }),
    ]);
    // They stopped working just now. This is so that they don't start again if the person is
    // ever added back.
    await disconnectAll(request, env, email);
    return Response.json({});
  }

  const { role } = given;
  if (!isRole(role)) return new Response("There's no such role", { status: 400 });
  const now = new Date().toISOString();
  await env.DB.batch(
    action === 'POST people/add'
      ? [
          env.DB.prepare(
            'INSERT INTO people (email, role, changed_at, changed_by) VALUES (?, ?, ?, ?)',
          ).bind(email, role, now, owner.email),
          log('add_person', { role }),
        ]
      : [
          env.DB.prepare(
            'UPDATE people SET role = ?, changed_at = ?, changed_by = ? WHERE email = ?',
          ).bind(role, now, owner.email, email),
          log('change_role', { before, role }),
        ],
  );
  return Response.json({});
}

async function readHistory(db: D1Database, before: number): Promise<RoleHistory> {
  const { results } = await db
    .prepare(
      `SELECT id, at, who, details->>'$.email' AS email, details->>'$.before' AS before,
         details->>'$.role' AS role
       FROM changes WHERE area = 'people' AND id < ? ORDER BY id DESC LIMIT ?`,
    )
    .bind(before, HISTORY_PAGE + 1)
    .all<RoleChange>();
  return { changes: results.slice(0, HISTORY_PAGE), more: results.length > HISTORY_PAGE };
}
