/**
 * Each business has its own Worker, with its own storage, keys and roles. This reads
 * businesses.json, and writes the Wrangler config for one business.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { experimental_readRawConfig as readConfig } from 'wrangler';
import { AREAS, type Area, parseRoles } from '../src/roles.ts';

export const ROOT = path.join(import.meta.dirname, '..');
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const ALL_AREAS = Object.keys(AREAS) as Area[];

export interface Business {
  id: string;
  name: string;
  /** The name of a Worker that was deployed before, whose storage and address it keeps. */
  worker: string | undefined;
  /** The `ROLES` secret. */
  roles: string;
  areas: Area[];
  settings: Record<string, string>;
}

export interface WranglerConfig {
  name?: string;
  vars?: Record<string, unknown>;
  triggers?: { crons: string[] };
  d1_databases?: { binding: string; [key: string]: unknown }[];
  kv_namespaces?: { binding: string; [key: string]: unknown }[];
  r2_buckets?: { binding: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

interface Namespace {
  id: string;
  title: string;
}

export function loadBusinesses(): Business[] {
  const file = path.join(ROOT, 'businesses.json');
  if (!existsSync(file)) throw new Error('Copy businesses.example.json to businesses.json first');
  return parseBusinesses(readFileSync(file, 'utf8'));
}

/** Any mistake is an error, so that nothing is deployed with half of its settings. */
export function parseBusinesses(json: string): Business[] {
  const businesses = Object.entries(object(JSON.parse(json), 'businesses.json')).map(
    ([id, value]) => {
      try {
        return parseBusiness(id, object(value, 'It'));
      } catch (error) {
        throw new Error(`${id}: ${error instanceof Error ? error.message : error}`);
      }
    },
  );
  if (!businesses.length) throw new Error('businesses.json has no businesses');
  if (new Set(businesses.map((business) => business.name)).size < businesses.length) {
    throw new Error('Two businesses have the same name');
  }
  if (new Set(businesses.map(workerName)).size < businesses.length) {
    throw new Error('Two businesses have the same Worker');
  }
  return businesses;
}

function parseBusiness(id: string, value: Record<string, unknown>): Business {
  const { name, roles, areas = ALL_AREAS, settings = {}, worker, ...unknown } = value;
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 30) {
    throw new Error('the ID must be up to 30 lowercase letters, numbers and single dashes');
  }
  const [extra] = Object.keys(unknown);
  if (extra) throw new Error(`unknown setting "${extra}"`);
  // Plaid shows it on its sign-in page, and allows 30.
  if (typeof name !== 'string' || !name.trim() || name.length > 30) {
    throw new Error('it needs a name of up to 30 characters');
  }
  if (worker !== undefined && (typeof worker !== 'string' || !/^[a-z0-9-]+$/.test(worker))) {
    throw new Error('"worker" must be the name of a Worker');
  }
  const known = parseRoles(JSON.stringify(roles ?? {}));
  if (![...known.values()].includes('owner')) throw new Error('it needs an owner in roles');
  if (!Array.isArray(areas) || !areas.length || areas.some((area) => !ALL_AREAS.includes(area))) {
    throw new Error(`"areas" must be a list with any of ${ALL_AREAS.join(', ')}`);
  }
  for (const [key, setting] of Object.entries(object(settings, '"settings"'))) {
    if (typeof setting !== 'string') throw new Error(`${key} must be in quotes`);
  }
  return {
    id,
    name,
    worker,
    roles: JSON.stringify(Object.fromEntries(known)),
    areas,
    settings: settings as Record<string, string>,
  };
}

function workerName(business: Business): string {
  return business.worker ?? `bizloop-${business.id}`;
}

/**
 * The config for one business. `base` is wrangler.jsonc, and `namespaces` has the KV
 * namespaces that are already in the Cloudflare account.
 */
export function businessConfig(
  base: WranglerConfig,
  business: Business,
  namespaces: Namespace[] = [],
): WranglerConfig {
  for (const key of Object.keys(business.settings)) {
    if (['BUSINESS', 'AREAS'].includes(key) || !(key in (base.vars ?? {}))) {
      throw new Error(`${business.id}: there's no setting named ${key}`);
    }
  }
  const name = workerName(business);
  // The names that Wrangler gives them too.
  const named = (binding: string) => `${name}-${binding.toLowerCase().replaceAll('_', '-')}`;
  return {
    ...base,
    name,
    vars: {
      ...base.vars,
      ...business.settings,
      BUSINESS: business.name,
      AREAS: business.areas.join(', '),
    },
    // Only the ledger has something to import.
    triggers: business.areas.includes('ledger') ? (base.triggers ?? { crons: [] }) : { crons: [] },
    // Never uses an ID from `base`, which could be another business's storage. The names make a
    // second deploy find the same storage. A Worker from before keeps what it has, whatever
    // that's called.
    d1_databases: (base.d1_databases ?? []).map(({ binding, migrations_dir }) => ({
      binding,
      migrations_dir,
      ...(!business.worker && { database_name: named(binding) }),
    })),
    r2_buckets: (base.r2_buckets ?? []).map(({ binding }) => ({
      binding,
      ...(!business.worker && { bucket_name: named(binding) }),
    })),
    // These can't be named here, so this finds the one with the name Wrangler gives it. It's
    // needed only if a first deploy failed after making it.
    kv_namespaces: (base.kv_namespaces ?? []).map(({ binding }) => {
      const made = namespaces.find((namespace) => namespace.title === named(binding));
      return { binding, ...(made && { id: made.id }) };
    }),
  };
}

/** The KV namespaces in the Cloudflare account. */
export function listNamespaces(): Namespace[] {
  const { status, stdout } = spawnSync(process.execPath, [WRANGLER, 'kv', 'namespace', 'list'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
  });
  if (status !== 0) throw new Error("Couldn't list the KV namespaces in your Cloudflare account");
  return JSON.parse(stdout.slice(stdout.indexOf('[')));
}

/** Runs Wrangler for one business. Returns whether it worked. */
export function runWrangler(
  business: Business,
  args: string[],
  { input, namespaces }: { input?: string; namespaces?: Namespace[] } = {},
): boolean {
  // Next to wrangler.jsonc, because the paths in it are relative.
  const file = `wrangler.${business.id}.jsonc`;
  const base = readConfig({ config: path.join(ROOT, 'wrangler.jsonc') }).rawConfig;
  const config = businessConfig(base as WranglerConfig, business, namespaces);
  writeFileSync(path.join(ROOT, file), `${JSON.stringify(config, null, 2)}\n`);

  // Run without a shell, so that nothing in the arguments is taken as a command.
  const { status } = spawnSync(process.execPath, [WRANGLER, ...args, '--config', file], {
    cwd: ROOT,
    ...(input !== undefined && { input }),
    stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  });
  return status === 0;
}

export function saveSecrets(business: Business, secrets: Record<string, string>): boolean {
  // Goes over stdin, so other programs can't see it in the command.
  return runWrangler(business, ['secret', 'bulk'], { input: JSON.stringify(secrets) });
}

export function findBusiness(businesses: Business[], id: string | undefined): Business {
  const found = businesses.find((business) => business.id === id);
  if (found) return found;
  const known = businesses.map((business) => business.id).join(', ');
  throw new Error(id ? `No business "${id}". There's ${known}` : `Say which business: ${known}`);
}

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} must be an object, in {}`);
  }
  return value as Record<string, unknown>;
}
