import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  type Business,
  businessConfig,
  parseBusinesses,
  type WranglerConfig,
} from './businesses.ts';

const roles = { 'a@example.com': 'owner' };
const acme = { name: 'Acme', roles, settings: { START_DATE: '2026-02-01' } };
const parse = (value: unknown) => parseBusinesses(JSON.stringify(value));

/** As it could be if someone deployed it directly, with IDs written into it. */
const base: WranglerConfig = {
  name: 'bizloop',
  main: 'src/index.ts',
  triggers: { crons: ['1 1 * * *'] },
  vars: { START_DATE: '2026-01-01', TIMEZONE: 'America/New_York', BUSINESS: 'Test', AREAS: '' },
  d1_databases: [{ binding: 'DB', migrations_dir: 'migrations', database_id: 'old-db' }],
  kv_namespaces: [{ binding: 'OAUTH_KV', id: 'old-kv' }],
  r2_buckets: [{ binding: 'FILES', bucket_name: 'old-files' }],
};
const vars = {
  START_DATE: '2026-02-01',
  TIMEZONE: 'America/New_York',
  BUSINESS: 'Acme',
  AREAS: 'ledger, google-ads',
};

test('the example is valid', () => {
  const read = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  const businesses = parseBusinesses(read('businesses.example.json'));
  assert.equal(businesses.length, 2);
  const settings = businesses.flatMap((business) => Object.keys(business.settings));
  for (const key of settings) assert.match(read('wrangler.jsonc'), new RegExp(`"${key}": "`));
});

test('each business has its own Worker, storage and settings', () => {
  const [one, two] = parse({ acme, other: { ...acme, name: 'Other' } }) as [Business, Business];
  assert.deepEqual(businessConfig(base, one), {
    name: 'bizloop-acme',
    main: 'src/index.ts',
    triggers: { crons: ['1 1 * * *'] },
    vars,
    d1_databases: [
      { binding: 'DB', migrations_dir: 'migrations', database_name: 'bizloop-acme-db' },
    ],
    kv_namespaces: [{ binding: 'OAUTH_KV' }],
    r2_buckets: [{ binding: 'FILES', bucket_name: 'bizloop-acme-files' }],
  });
  // Finds its own namespace again, and never another business's.
  const there = [{ id: 'acme-kv', title: 'bizloop-acme-oauth-kv' }];
  const namespaces = (business: Business) => businessConfig(base, business, there).kv_namespaces;
  assert.deepEqual(namespaces(one), [{ binding: 'OAUTH_KV', id: 'acme-kv' }]);
  assert.deepEqual(namespaces(two), [{ binding: 'OAUTH_KV' }]);
});

test('a business can keep a Worker from before, and what it has', () => {
  const [one] = parse({ acme: { ...acme, worker: 'bizloop-ledger' } }) as [Business];
  const config = businessConfig(base, one);
  assert.equal(config.name, 'bizloop-ledger');
  // Without a name or ID, Wrangler uses what's already connected to that Worker.
  assert.deepEqual(config.d1_databases, [{ binding: 'DB', migrations_dir: 'migrations' }]);
  assert.deepEqual(config.r2_buckets, [{ binding: 'FILES' }]);
});

test('a business without the ledger has no daily import', () => {
  const [one] = parse({ acme: { ...acme, areas: ['google-ads'] } }) as [Business];
  const config = businessConfig(base, one);
  assert.deepEqual(config.triggers, { crons: [] });
  assert.equal(config.vars?.AREAS, 'google-ads');
});

test('mistakes are refused', () => {
  const mistakes: [unknown, RegExp][] = [
    [{}, /no businesses/],
    [{ 'Acme Inc': acme }, /lowercase/],
    [{ acme: { ...acme, name: '' } }, /needs a name/],
    [{ acme: { ...acme, roles: undefined } }, /needs an owner/],
    [{ acme: { ...acme, roles: { 'a@example.com': 'boss' } } }, /acme: ROLES has an unknown role/],
    [{ acme: { ...acme, areas: [] } }, /"areas" must be/],
    [{ acme: { ...acme, areas: ['legder'] } }, /"areas" must be/],
    [{ acme: { ...acme, ledger: {} } }, /unknown setting "ledger"/],
    [{ acme: { ...acme, settings: { START_DATE: 2026 } } }, /in quotes/],
    [{ acme, other: acme }, /same name/],
    [{ acme, other: { ...acme, name: 'B', worker: 'bizloop-acme' } }, /same Worker/],
  ];
  for (const [value, message] of mistakes) assert.throws(() => parse(value), message);
  for (const settings of [{ STRAT_DATE: '2026-01-01' }, { BUSINESS: 'Other' }]) {
    const [one] = parse({ acme: { ...acme, settings } }) as [Business];
    assert.throws(() => businessConfig(base, one), /no setting named/);
  }
});
