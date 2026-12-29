export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  /** Which apps are connected, and their tokens. Only the OAuth library uses it. */
  OAUTH_KV: KVNamespace;
  FILES: R2Bucket;
  /** The name of the business this is for. */
  BUSINESS: string;
  /** The areas this business uses, with commas in between. */
  AREAS: string;
  /** The sites that apps can connect from, with commas in between. */
  APP_HOSTS: string;
  START_DATE: string;
  TIMEZONE: string;
  PLAID_ENV: string;
  /** The most a campaign's daily budget can be set to, in the ad account's currency. */
  MAX_DAILY_BUDGET: string;
  /** The only ad accounts it can use, with commas in between. Empty means all of them. */
  CUSTOMER_IDS: string;
  /** A secret: who has which role. Nobody gets in without it. */
  ROLES?: string;
  // Secrets. A source without its keys is skipped.
  STRIPE_RESTRICTED_KEY?: string;
  PLAID_CLIENT_ID?: string;
  PLAID_SECRET?: string;
  TOKEN_KEY?: string;
  GOOGLE_ADS_DEVELOPER_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  /** The manager account's ID, if you reach the ad account through one. */
  GOOGLE_ADS_LOGIN_CUSTOMER_ID?: string;
}
