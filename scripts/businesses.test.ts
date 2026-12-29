import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  type Business,
  businessConfig,
  parseBusinesses,
  toolNames,
  type WranglerConfig,
} from './businesses.ts';

const TOOLS = ['google-ads', 'ledger'];
const roles = { 'a@example.com': 'owner' };
const acme = { name: 'Acme', roles, ledger: { START_DATE: '2026-02-01' } };
const parse = (value: unknown) => parseBusinesses(JSON.stringify(value), TOOLS);

/** A tool that was already deployed, so its config has IDs. */
const base: WranglerConfig = {
  name: 'bizloop-ledger',
  main: 'src/index.ts',
  vars: { START_DATE: '2026-01-01', TIMEZONE: 'America/New_York', BUSINESS: 'Test' },
  d1_databases: [{ binding: 'DB', migrations_dir: 'migrations', database_id: 'old-db' }],
  kv_namespaces: [{ binding: 'KV', id: 'old-kv' }],
  r2_buckets: [{ binding: 'FILES', bucket_name: 'old-files' }],
};

test('the example is valid', () => {
  const example = readFileSync(new URL('../businesses.example.json', import.meta.url), 'utf8');
  assert.equal(parseBusinesses(example, toolNames()).length, 2);
});

test('each business has its own Worker, storage and settings', () => {
  const [one, two] = parse({ acme, other: { ...acme, name: 'Other' } }) as [Business, Business];
  const config = businessConfig(base, one, 'ledger');
  assert.deepEqual(config, {
    name: 'bizloop-acme-ledger',
    main: 'src/index.ts',
    vars: { START_DATE: '2026-02-01', TIMEZONE: 'America/New_York', BUSINESS: 'Acme' },
    d1_databases: [
      { binding: 'DB', migrations_dir: 'migrations', database_name: 'bizloop-acme-ledger-db' },
    ],
    kv_namespaces: [{ binding: 'KV' }],
    r2_buckets: [{ binding: 'FILES', bucket_name: 'bizloop-acme-ledger-files' }],
  });
  // Finds its own namespace again, and never another business's.
  const there = [{ id: 'acme-kv', title: 'bizloop-acme-ledger-kv' }];
  const namespaces = (business: Business) =>
    businessConfig(base, business, 'ledger', there).kv_namespaces;
  assert.deepEqual(namespaces(one), [{ binding: 'KV', id: 'acme-kv' }]);
  assert.deepEqual(namespaces(two), [{ binding: 'KV' }]);
});

test('an existing business keeps its Worker and storage', () => {
  const [one] = parse({ acme: { ...acme, existing: true } }) as [Business];
  assert.deepEqual(businessConfig(base, one, 'ledger'), {
    ...base,
    vars: { START_DATE: '2026-02-01', TIMEZONE: 'America/New_York', BUSINESS: 'Acme' },
  });
});

test('mistakes are refused', () => {
  const mistakes: [unknown, RegExp][] = [
    [{}, /no businesses/],
    [{ 'Acme Inc': acme }, /lowercase/],
    [{ acme: { ...acme, name: '' } }, /needs a name/],
    [{ acme: { ...acme, roles: undefined } }, /needs an owner/],
    [{ acme: { ...acme, roles: { 'a@example.com': 'boss' } } }, /acme: ROLES has an unknown role/],
    [{ acme: { name: 'Acme', roles } }, /needs a tool/],
    [{ acme: { ...acme, legder: {} } }, /unknown setting "legder"/],
    [{ acme: { ...acme, ledger: { START_DATE: 2026 } } }, /in quotes/],
    [{ acme, other: acme }, /same name/],
    [
      { acme: { ...acme, existing: true }, other: { ...acme, name: 'B', existing: true } },
      /Only one/,
    ],
  ];
  for (const [value, message] of mistakes) assert.throws(() => parse(value), message);
  for (const settings of [{ STRAT_DATE: '2026-01-01' }, { BUSINESS: 'Other' }]) {
    const [one] = parse({ acme: { ...acme, ledger: settings } }) as [Business];
    assert.throws(() => businessConfig(base, one, 'ledger'), /no setting named/);
  }
});
