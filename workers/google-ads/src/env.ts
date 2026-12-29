export interface Env {
  DB: D1Database;
  KV: KVNamespace;
  /** The most a campaign's daily budget can be set to, in the ad account's currency. */
  MAX_DAILY_BUDGET: string;
  /** The only ad accounts it can use, with commas in between. Empty means all of them. */
  CUSTOMER_IDS: string;
  /** The name of the business these ads are for. */
  BUSINESS: string;
  /** A secret: who has which role. Nobody gets in without it. */
  ROLES?: string;
  // Secrets.
  GOOGLE_ADS_DEVELOPER_TOKEN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  /** The manager account's ID, if you reach the ad account through one. */
  GOOGLE_ADS_LOGIN_CUSTOMER_ID?: string;
}
