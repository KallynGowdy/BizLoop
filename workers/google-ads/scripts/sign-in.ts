/**
 * Signs in to Google Ads for one business, and saves the sign-in as its Worker's secrets.
 *
 *   npm run sign-in -- acme       saves it for that business
 *   npm run sign-in -- --local    saves it in .dev.vars, for `npm run dev`
 *
 * Run it on your own computer. The refresh token is never printed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import {
  type Business,
  findBusiness,
  loadBusinesses,
  saveSecrets,
} from '../../../scripts/businesses.ts';

const root = path.join(import.meta.dirname, '..');
const business = process.argv.includes('--local') ? null : chosenBusiness();
if (business) console.log(`Sign in as someone who can use the ads of ${business.name}.`);

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const clientId = (await prompt.question('Client ID: ')).trim();
const clientSecret = (await prompt.question('Client secret: ')).trim();
prompt.close();

const verifier = randomBytes(32).toString('base64url');
const state = randomBytes(16).toString('base64url');
const { code, redirect } = await askInBrowser();

const response = await fetch('https://oauth2.googleapis.com/token', {
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: clientId,
    client_secret: clientSecret,
    code,
    code_verifier: verifier,
    redirect_uri: redirect,
  }),
});
const result = (await response.json()) as { refresh_token?: string; error?: string };
if (!result.refresh_token) {
  console.error(`Google didn't give a refresh token (${result.error ?? response.status})`);
  process.exit(1);
}
save({
  GOOGLE_CLIENT_ID: clientId,
  GOOGLE_CLIENT_SECRET: clientSecret,
  GOOGLE_REFRESH_TOKEN: result.refresh_token,
});

/** Checked first, so nobody signs in for nothing. */
function chosenBusiness(): Business {
  try {
    const found = findBusiness(loadBusinesses(), process.argv[2]);
    if (!found.tools.has('google-ads')) throw new Error(`${found.id} doesn't use google-ads`);
    return found;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

function askInBrowser(): Promise<{ code: string; redirect: string }> {
  return new Promise((resolve, reject) => {
    let redirect = '';
    const server = createServer((request, answer) => {
      const query = new URL(request.url ?? '/', redirect).searchParams;
      if (query.get('state') !== state) {
        answer.writeHead(404).end();
        return;
      }
      const code = query.get('code');
      answer.end(code ? 'Signed in. You can close this tab.' : 'Nothing was changed.');
      server.close();
      if (code) resolve({ code, redirect });
      else reject(new Error(`Google said ${query.get('error')}`));
    });
    server.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirect,
        scope: 'https://www.googleapis.com/auth/adwords',
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        // Both are needed to get a refresh token every time.
        access_type: 'offline',
        prompt: 'consent',
      }).toString();
      console.log(`\nOpen this page on this computer, and sign in:\n\n${url}\n`);
    });
  });
}

function save(secrets: Record<string, string>): void {
  if (!business) {
    const file = path.join(root, '.dev.vars');
    const kept = (existsSync(file) ? readFileSync(file, 'utf8') : '')
      .split('\n')
      .filter((line) => line && !((line.split('=')[0]?.trim() as string) in secrets));
    const added = Object.entries(secrets).map(([name, value]) => `${name}=${value}`);
    writeFileSync(file, `${[...kept, ...added].join('\n')}\n`, { mode: 0o600 });
    console.log('Saved in .dev.vars');
    return;
  }
  if (!saveSecrets(business, 'google-ads', secrets)) process.exitCode = 1;
}
