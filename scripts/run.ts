/**
 * Works with the businesses in businesses.json. See docs/setup.md.
 *
 *   npm run deploy                             every business
 *   npm run deploy -- acme                     one business
 *   npm run owner -- acme you@example.com      makes someone an owner of a business
 *   npm run wrangler -- acme secret put NAME   any Wrangler command, for one business
 */
import {
  type Business,
  findBusiness,
  listNamespaces,
  loadBusinesses,
  runWrangler,
} from './businesses.ts';
import { addOwner } from './owner.ts';

const [command, ...args] = process.argv.slice(2);

try {
  const businesses = loadBusinesses();
  if (command === 'wrangler') {
    const [id, ...rest] = args;
    const business = findBusiness(businesses, id);
    if (!rest.length) throw new Error('Like: npm run wrangler -- acme tail');
    if (!runWrangler(business, rest)) process.exitCode = 1;
  } else if (command === 'owner') {
    const [id, email, ...extra] = args;
    const business = findBusiness(businesses, id);
    const sql = addOwner(email).join(';\n');
    if (extra.length) throw new Error(`Didn't expect "${extra.join(' ')}"`);
    if (!runWrangler(business, ['d1', 'execute', 'DB', '--remote', '--command', sql])) {
      throw new Error("That didn't work. If there's no such table, deploy the business first");
    }
    console.log(`\n${email} is now an owner of ${business.name}.`);
  } else if (command === 'deploy') {
    const [id, ...extra] = args;
    if (extra.length) throw new Error(`Didn't expect "${extra.join(' ')}"`);
    const namespaces = listNamespaces();
    const failed = (id ? [findBusiness(businesses, id)] : businesses).filter((business) => {
      console.log(`\n=== ${business.name} ===`);
      return !deploy(business, namespaces);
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
