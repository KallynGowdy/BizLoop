export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  FILES: R2Bucket;
  START_DATE: string;
  TIMEZONE: string;
  /** The name of the business these books are for. */
  BUSINESS: string;
  PLAID_ENV: string;
  /** A secret: who has which role. Nobody gets in without it. */
  ROLES?: string;
  // Secrets. A source without its keys is skipped.
  STRIPE_RESTRICTED_KEY?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  TOKEN_KEY?: string;
}
