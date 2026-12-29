/**
 * Works with the businesses in businesses.json. See docs/setup.md.
 *
 *   npm run deploy                             every business
 *   npm run deploy -- acme                     one business
 *   npm run deploy -- --keep-roles             leaves who has which role as it is
 *   npm run roles -- acme                      only saves who has which role
 *   npm run wrangler -- acme secret put NAME   any Wrangler command, for one business
 */
import {
  type Business,
  findBusiness,
  listNamespaces,
  loadBusinesses,
  runWrangler,
  saveSecrets,
} from './businesses.ts';

const [command, ...args] = process.argv.slice(2);

try {
  const businesses = loadBusinesses();
  if (command === 'wrangler') {
    const [id, ...rest] = args;
    const business = findBusiness(businesses, id);
    if (!rest.length) throw new Error('Like: npm run wrangler -- acme tail');
    if (!runWrangler(business, rest)) process.exitCode = 1;
  } else if (command === 'deploy' || command === 'roles') {
    const keepRoles = command === 'deploy' && args.includes('--keep-roles');
    const [id, ...extra] = args.filter((arg) => arg !== '--keep-roles');
    if (extra.length) throw new Error(`Didn't expect "${extra.join(' ')}"`);
    const namespaces = command === 'deploy' ? listNamespaces() : [];
    const failed = (id ? [findBusiness(businesses, id)] : businesses).filter((business) => {
      console.log(`\n=== ${business.name} ===`);
      const worked =
        (command === 'roles' || deploy(business, namespaces)) &&
        (keepRoles || saveSecrets(business, { ROLES: business.roles }));
      return !worked;
    });
    if (failed.length) {
      throw new Error(`\nDidn't finish: ${failed.map((business) => business.id).join(', ')}`);
    }
  } else {
    throw new Error(`Unknown command: ${command}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

function deploy(business: Business, namespaces: ReturnType<typeof listNamespaces>): boolean {
  return (
    // Without this, Wrangler can offer to connect storage that belongs to another business.
    runWrangler(business, ['deploy', '--experimental-auto-create'], { namespaces }) &&
    runWrangler(business, ['d1', 'migrations', 'apply', 'DB', '--remote'])
  );
}
