/**
 * Each business has its own copy of each tool: its own Worker, storage, keys and roles. This
 * reads businesses.json, and writes the Wrangler config for one business's copy.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { experimental_readRawConfig as readConfig } from 'wrangler';
import { parseRoles } from '../packages/mcp-kit/src/roles.ts';

const ROOT = path.join(import.meta.dirname, '..');
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

export interface Business {
  id: string;
  name: string;
  /** Uses the Workers and storage that were deployed before there were businesses. */
  existing: boolean;
  /** The `ROLES` secret. */
  roles: string;
  /** The settings for each tool that the business uses. */
  tools: Map<string, Record<string, string>>;
}

export interface WranglerConfig {
  name?: string;
  vars?: Record<string, unknown>;
  d1_databases?: { binding: string; [key: string]: unknown }[];
  kv_namespaces?: { binding: string; [key: string]: unknown }[];
  r2_buckets?: { binding: string; [key: string]: unknown }[];
  [key: string]: unknown;
}

export function toolNames(): string[] {
  return readdirSync(path.join(ROOT, 'workers')).filter((name) =>
    existsSync(path.join(ROOT, 'workers', name, 'wrangler.jsonc')),
  );
}

export function loadBusinesses(): Business[] {
  const file = path.join(ROOT, 'businesses.json');
  if (!existsSync(file)) throw new Error('Copy businesses.example.json to businesses.json first');
  return parseBusinesses(readFileSync(file, 'utf8'), toolNames());
}

/** Any mistake is an error, so that nothing is deployed with half of its settings. */
export function parseBusinesses(json: string, toolsThereAre: string[]): Business[] {
  const businesses = Object.entries(object(JSON.parse(json), 'businesses.json')).map(
    ([id, value]): Business => {
      if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(id) || id.length > 30) {
        throw new Error(`"${id}" must be up to 30 lowercase letters, numbers and single dashes`);
      }
      const { name, roles, existing = false, ...tools } = object(value, id);
      // Plaid shows it on its sign-in page, and allows 30.
      if (typeof name !== 'string' || !name.trim() || name.length > 30) {
        throw new Error(`${id} needs a name of up to 30 characters`);
      }
      if (typeof existing !== 'boolean') throw new Error(`${id}: "existing" must be true or false`);
      let known: ReturnType<typeof parseRoles>;
      try {
        known = parseRoles(JSON.stringify(roles ?? {}));
      } catch (error) {
        throw new Error(`${id}: ${error instanceof Error ? error.message : error}`);
      }
      if (![...known.values()].includes('owner')) throw new Error(`${id} needs an owner in roles`);
      if (!Object.keys(tools).length) {
        throw new Error(`${id} needs a tool: ${toolsThereAre.join(' or ')}`);
      }
      return {
        id,
        name,
        existing,
        roles: JSON.stringify(Object.fromEntries(known)),
        tools: new Map(
          Object.entries(tools).map(([tool, settings]) => {
            if (!toolsThereAre.includes(tool)) throw new Error(`${id}: unknown setting "${tool}"`);
            const vars = object(settings, `${id}: ${tool}`);
            for (const [key, setting] of Object.entries(vars)) {
              if (typeof setting !== 'string') throw new Error(`${id}: ${key} must be in quotes`);
            }
            return [tool, vars as Record<string, string>];
          }),
        ),
      };
    },
  );
  if (!businesses.length) throw new Error('businesses.json has no businesses');
  if (new Set(businesses.map((business) => business.name)).size < businesses.length) {
    throw new Error('Two businesses have the same name');
  }
  if (businesses.filter((business) => business.existing).length > 1) {
    throw new Error('Only one business can be "existing"');
  }
  return businesses;
}

/**
 * The config for one business's copy of a tool. `base` is the tool's own wrangler.jsonc, and
 * `namespaces` has the KV namespaces that are already in the Cloudflare account.
 */
export function businessConfig(
  base: WranglerConfig,
  business: Business,
  tool: string,
  namespaces: { id: string; title: string }[] = [],
): WranglerConfig {
  const settings = business.tools.get(tool);
  if (!settings) throw new Error(`${business.id} doesn't use ${tool}`);
  for (const key of Object.keys(settings)) {
    if (key === 'BUSINESS' || !(key in (base.vars ?? {}))) {
      throw new Error(`${business.id}: ${tool} has no setting named ${key}`);
    }
  }
  const vars = { ...base.vars, ...settings, BUSINESS: business.name };
  if (business.existing) return { ...base, vars };

  const name = `bizloop-${business.id}-${tool}`;
  const named = (binding: string) => `${name}-${binding.toLowerCase()}`;
  return {
    ...base,
    name,
    vars,
    // Never uses an ID from `base`: it's another business's storage. The names make a second
    // deploy find the same storage, even without this file.
    ...(base.d1_databases && {
      d1_databases: base.d1_databases.map(({ binding, migrations_dir }) => ({
        binding,
        migrations_dir,
        database_name: named(binding),
      })),
    }),
    ...(base.r2_buckets && {
      r2_buckets: base.r2_buckets.map(({ binding }) => ({ binding, bucket_name: named(binding) })),
    }),
    // These can't be named here, so this finds the one with the name Wrangler gives it. It's
    // needed only if a first deploy failed after making it.
    ...(base.kv_namespaces && {
      kv_namespaces: base.kv_namespaces.map(({ binding }) => {
        const made = namespaces.find((namespace) => namespace.title === named(binding));
        return { binding, ...(made && { id: made.id }) };
      }),
    }),
  };
}

/** The KV namespaces in the Cloudflare account. */
export function listNamespaces(): { id: string; title: string }[] {
  const { status, stdout } = spawnSync(process.execPath, [WRANGLER, 'kv', 'namespace', 'list'], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
  });
  if (status !== 0) throw new Error("Couldn't list the KV namespaces in your Cloudflare account");
  return JSON.parse(stdout.slice(stdout.indexOf('[')));
}

/** Runs Wrangler on one business's copy of a tool. Returns whether it worked. */
export function runWrangler(
  business: Business,
  tool: string,
  args: string[],
  { input, namespaces }: { input?: string; namespaces?: { id: string; title: string }[] } = {},
): boolean {
  const cwd = path.join(ROOT, 'workers', tool);
  // Next to the tool's own config, because the paths in it are relative.
  const file = `wrangler.${business.id}.jsonc`;
  const base = readConfig({ config: path.join(cwd, 'wrangler.jsonc') }).rawConfig;
  const config = businessConfig(base as WranglerConfig, business, tool, namespaces);
  writeFileSync(path.join(cwd, file), `${JSON.stringify(config, null, 2)}\n`);

  // Run without a shell, so that nothing in the arguments is taken as a command.
  const { status } = spawnSync(process.execPath, [WRANGLER, ...args, '--config', file], {
    cwd,
    ...(input !== undefined && { input }),
    stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
  });
  return status === 0;
}

export function saveSecrets(
  business: Business,
  tool: string,
  secrets: Record<string, string>,
): boolean {
  // Goes over stdin, so other programs can't see it in the command.
  return runWrangler(business, tool, ['secret', 'bulk'], { input: JSON.stringify(secrets) });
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
