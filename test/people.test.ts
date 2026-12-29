import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { addOwner } from '../scripts/owner.ts';
import type { PersonWithRole } from '../src/dashboard-types.ts';
import { callTool, context, listTools, post, send } from './helpers.ts';

const NEW = 'new@example.com';

const people = async () => {
  const list = await (await send('/app/api/people')).json<PersonWithRole[]>();
  return Object.fromEntries(list.map(({ email, role }) => [email, role]));
};

const history = async () =>
  (await env.DB.prepare('SELECT who, action, details, area FROM changes ORDER BY id').all())
    .results;

describe('an owner', () => {
  it('can add someone, change their role and remove them, right away', async () => {
    const opens = async () => (await send('/app/api/me', {}, context(NEW))).status;
    expect(await opens()).toBe(403);
    expect((await post('people/add', { email: ' New@Example.com ', role: 'marketing' })).ok).toBe(
      true,
    );
    expect(await people()).toMatchObject({ [NEW]: 'marketing' });
    expect(await opens()).toBe(200);
    expect(await listTools({ email: NEW })).not.toContain('add_transaction');

    expect((await post('people/change', { email: NEW, role: 'accountant' })).ok).toBe(true);
    expect(await listTools({ email: NEW })).toContain('add_transaction');

    expect((await post('people/remove', { email: NEW })).ok).toBe(true);
    expect(await opens()).toBe(403);
    const change = { who: 'owner@example.com', area: 'people' };
    expect(await history()).toEqual([
      { ...change, action: 'add_person', details: `{"email":"${NEW}","role":"marketing"}` },
      {
        ...change,
        action: 'change_role',
        details: `{"email":"${NEW}","before":"marketing","role":"accountant"}`,
      },
      { ...change, action: 'remove_person', details: `{"email":"${NEW}","before":"accountant"}` },
    ]);
    // It isn't part of the books, which every role can read.
    expect(JSON.parse(await callTool('list_changes')).changes).toEqual([]);
  });

  it("can't change or remove themselves, so there's always one left", async () => {
    const before = await people();
    for (const email of ['owner@example.com', 'OWNER@example.com']) {
      for (const [action, role] of [['change', 'read-only'], ['remove']]) {
        const response = await post(`people/${action}`, { email, role });
        expect(await response.text()).toContain('Only another owner');
      }
    }
    expect(await people()).toEqual(before);
  });

  it('is told about a mistake, and nothing changes', async () => {
    const before = await people();
    const reader = 'reader@example.com';
    for (const [action, body, status] of [
      ['add', { email: 'nobody', role: 'owner' }, 400],
      ['add', { email: 'Someone <a@example.com>', role: 'owner' }, 400],
      ['add', { role: 'owner' }, 400],
      ['add', { email: NEW, role: 'toString' }, 400],
      ['add', { email: NEW }, 400],
      // It doesn't quietly change the role that they have.
      ['add', { email: reader, role: 'owner' }, 409],
      ['change', { email: reader, role: 'boss' }, 400],
      // Another owner may have removed them in the meantime.
      ['change', { email: NEW, role: 'owner' }, 404],
      ['remove', { email: NEW }, 404],
      ['promote', { email: reader }, 404],
    ] as const) {
      expect((await post(`people/${action}`, body)).status).toBe(status);
    }
    expect(await people()).toEqual(before);
    expect(await history()).toEqual([]);
  });
});

it('refuses everyone else, who also cannot see the list', async () => {
  const before = await people();
  for (const name of ['accountant', 'marketing', 'reader', 'stranger']) {
    const email = `${name}@example.com`;
    expect((await send('/app/api/people', {}, context(email))).status).toBe(403);
    for (const [action, body] of [
      ['add', { email: NEW, role: 'owner' }],
      ['change', { email, role: 'owner' }],
      ['remove', { email: 'owner@example.com' }],
    ] as const) {
      expect((await post(`people/${action}`, body, email)).status).toBe(403);
    }
  }
  expect(await people()).toEqual(before);
});

it('has no tool for it, so no app can let anyone in', async () => {
  const tools = await listTools({ email: 'owner@example.com' });
  expect(tools.filter((name) => /role|person|people|owner|member|user/.test(name))).toEqual([]);
});

it('gets its first owner from a command, which also works on someone with a role', async () => {
  await env.DB.exec('DELETE FROM people');
  for (const email of ["O'Neil@example.com", 'owner@example.com', 'owner@example.com']) {
    await env.DB.prepare(addOwner(email)).run();
  }
  expect(await people()).toEqual({ "o'neil@example.com": 'owner', 'owner@example.com': 'owner' });
  for (const bad of [undefined, 'owner']) expect(() => addOwner(bad)).toThrow('npm run owner');
});
