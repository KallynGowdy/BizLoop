/** Connects a bank through Plaid's own sign-in page, or repairs a connection. */
import { logChange } from '@bizloop/mcp-kit';
import type { Env } from './env.ts';
import { type PlaidAccount, plaidClient, saveBankAccounts } from './plaid.ts';
import { decrypt, encrypt, importKey } from './secrets.ts';

const HISTORY_DAYS = 730; // the most Plaid allows; it can't be raised later
const LINK_SECONDS = 4 * 60 * 60;

interface PendingLink {
  link_token: string;
  repair: boolean;
}

/** Starts a connection, and returns the page where the person signs in to the bank. */
export async function startConnection(env: Env, name: string, repair: boolean): Promise<string> {
  const post = plaidClient(env);
  // Checks that a token can be saved before there is one to save.
  await importKey(env.TOKEN_KEY ?? '');
  const saved = await savedToken(env, name);
  if (repair && !saved) throw new Error(`There's no bank connection named ${name} to repair`);
  if (!repair && saved) throw new Error(`${name} is already connected. To fix it, use repair`);

  const link = await post<{ link_token: string; hosted_link_url: string }>('/link/token/create', {
    client_name: env.BOOKS_TITLE,
    language: 'en',
    country_codes: ['US'],
    user: { client_user_id: 'bizloop' },
    hosted_link: {},
    ...(saved
      ? // Also lets the person add or remove accounts, such as a card at the same bank.
        { access_token: saved, update: { account_selection_enabled: true } }
      : {
          products: ['transactions'],
          transactions: { days_requested: HISTORY_DAYS },
        }),
  });
  const pending: PendingLink = { link_token: link.link_token, repair };
  await env.KV.put(key(name), JSON.stringify(pending), { expirationTtl: LINK_SECONDS });
  return link.hosted_link_url;
}

/** Saves the connection once the person has signed in, and returns its accounts. */
export async function finishConnection(
  env: Env,
  who: string,
  name: string,
): Promise<{ plaid_id: string; name: string; mask: string | null; account: string | null }[]> {
  const post = plaidClient(env);
  const db = env.DB;
  const pending = await env.KV.get<PendingLink>(key(name), 'json');
  if (!pending) throw new Error(`Nothing is waiting for ${name}. Start again with connect_bank`);

  let token = await savedToken(env, name);
  if (!token) {
    const publicToken = await findPublicToken(post, pending.link_token);
    // Not retried, because the public token works only once.
    const exchanged = await post<{ access_token: string }>(
      '/item/public_token/exchange',
      { public_token: publicToken },
      1,
    );
    token = exchanged.access_token;
    await db.batch([
      db
        .prepare('INSERT INTO bank_connections (name, encrypted_token) VALUES (?, ?)')
        .bind(name, await encrypt(env.TOKEN_KEY ?? '', name, token)),
      logChange(db, who, 'connect_bank', { name }),
    ]);
  }
  const { accounts } = await post<{ accounts: PlaidAccount[] }>('/accounts/get', {
    access_token: token,
  });
  await db.batch(saveBankAccounts(db, name, accounts));
  await env.KV.delete(key(name));
  const { results } = await db
    .prepare('SELECT plaid_id, name, mask, account FROM bank_accounts WHERE connection = ?')
    .bind(name)
    .all<{ plaid_id: string; name: string; mask: string | null; account: string | null }>();
  return results;
}

async function findPublicToken(
  post: ReturnType<typeof plaidClient>,
  linkToken: string,
): Promise<string> {
  const { link_sessions: sessions = [] } = await post<{
    link_sessions?: {
      finished_at?: string | null;
      on_success?: { public_token?: string } | null;
      results?: { item_add_results?: { public_token?: string }[] } | null;
    }[];
  }>('/link/token/get', { link_token: linkToken });
  for (const session of sessions) {
    // `on_success` is the older name for the same thing.
    const added = [...(session.results?.item_add_results ?? []), session.on_success ?? {}];
    const found = added.find((result) => result.public_token)?.public_token;
    if (found) return found;
  }
  throw new Error(
    sessions.some((session) => session.finished_at)
      ? 'The sign-in ended without connecting a bank. Start again with connect_bank'
      : "The bank sign-in isn't finished yet",
  );
}

async function savedToken(env: Env, name: string): Promise<string | null> {
  const saved = await env.DB.prepare('SELECT encrypted_token FROM bank_connections WHERE name = ?')
    .bind(name)
    .first<string>('encrypted_token');
  return saved && decrypt(env.TOKEN_KEY ?? '', name, saved);
}

function key(name: string): string {
  return `link:${name}`;
}
