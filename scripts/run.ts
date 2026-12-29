/**
 * Works with the businesses in businesses.json. See docs/setup.md.
 *
 *   npm run deploy                                    every tool of every business
 *   npm run deploy -- acme ledger                     one business, or one of its tools
 *   npm run deploy -- --keep-roles                    leaves who has which role as it is
 *   npm run roles -- acme                             only saves who has which role
 *   npm run wrangler -- acme ledger secret put NAME   any Wrangler command, for one business
 */
import {
  type Business,
  findBusiness,
  listNamespaces,
  loadBusinesses,
  runWrangler,
  saveSecrets,
} from './businesses.ts';

const args = process.argv.slice(2);
const keepRoles = args[0] === 'deploy' && args.includes('--keep-roles');
const [command, id, tool, ...rest] = keepRoles
  ? args.filter((arg) => arg !== '--keep-roles')
  : args;

try {
  const businesses = loadBusinesses();
  if (command === 'wrangler') {
    const business = findBusiness(businesses, id);
    if (!tool || !rest.length) throw new Error('Like: npm run wrangler -- acme ledger tail');
    if (!runWrangler(business, tool, rest)) process.exitCode = 1;
  } else if (command === 'deploy' || command === 'roles') {
    const chosen = id ? [findBusiness(businesses, id)] : businesses;
    const namespaces = command === 'deploy' ? listNamespaces() : [];
    const failed: string[] = [];
    for (const business of chosen) {
      if (tool && !business.tools.has(tool)) throw new Error(`${business.id} doesn't use ${tool}`);
      for (const each of tool ? [tool] : business.tools.keys()) {
        console.log(`\n=== ${business.name}: ${each} ===`);
        const worked =
          (command === 'roles' || deploy(business, each, namespaces)) &&
          (keepRoles || saveRoles(business, each));
        if (!worked) failed.push(`${business.id} ${each}`);
      }
    }
    if (failed.length) throw new Error(`\nDidn't finish: ${failed.join(', ')}`);
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

function deploy(
  business: Business,
  name: string,
  namespaces: ReturnType<typeof listNamespaces>,
): boolean {
  return (
    // Without this, Wrangler can offer to connect storage that belongs to another business.
    runWrangler(business, name, ['deploy', '--experimental-auto-create'], { namespaces }) &&
    runWrangler(business, name, ['d1', 'migrations', 'apply', 'DB', '--remote'])
  );
}

function saveRoles(business: Business, name: string): boolean {
  return saveSecrets(business, name, { ROLES: business.roles });
}
