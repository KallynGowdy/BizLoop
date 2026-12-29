export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  FILES: R2Bucket;
  START_DATE: string;
  TIMEZONE: string;
  BOOKS_TITLE: string;
  PLAID_ENV: string;
  // Secrets. A source without its keys is skipped.
  STRIPE_RESTRICTED_KEY?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  TOKEN_KEY?: string;
}
