/**
 * Saves roles.json as the `ROLES` secret of each deployed Worker.
 *
 *   npm run roles               saves it for all of them
 *   npm run roles -- ledger     saves it for the ones you name
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseRoles } from '../packages/mcp-kit/src/roles.ts';

const root = path.join(import.meta.dirname, '..');
const file = path.join(root, 'roles.json');
const all = readdirSync(path.join(root, 'workers'));
const named = process.argv.slice(2);

try {
  const unknown = named.filter((name) => !all.includes(name));
  if (unknown.length) throw new Error(`No such tool: ${unknown.join(', ')}`);
  if (!existsSync(file)) throw new Error('Copy roles.example.json to roles.json first');
  const roles = parseRoles(readFileSync(file, 'utf8'));
  if (![...roles.values()].includes('owner')) throw new Error('roles.json needs an owner');
  const secrets = JSON.stringify({ ROLES: JSON.stringify(Object.fromEntries(roles)) });

  const failed = (named.length ? named : all).filter((name) => {
    console.log(`\n${name}:`);
    const { status } = spawnSync('npx', ['wrangler', 'secret', 'bulk'], {
      cwd: path.join(root, 'workers', name),
      input: secrets,
      stdio: ['pipe', 'inherit', 'inherit'],
      shell: process.platform === 'win32',
    });
    return status !== 0;
  });
  if (failed.length) {
    throw new Error(`Not saved for ${failed.join(', ')}, which may still have older roles`);
  }
  console.log(`\nSaved ${roles.size} people`);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
