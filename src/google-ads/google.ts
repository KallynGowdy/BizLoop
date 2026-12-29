/** A small client for the Google Ads REST API. */

import type { Env } from '../env.ts';
import { fetchWithRetry } from '../http.ts';

// Google retires a version about a year after its release:
// https://developers.google.com/google-ads/api/docs/sunset-dates
const API = 'https://googleads.googleapis.com/v26';
const TOKEN_KEY = 'google-access-token';

export type Row = Record<string, unknown>;
export type Operation = Record<string, Record<string, unknown>>;

/** Google answered, and refused. Nothing was changed. */
export class GoogleRefusal extends Error {}

interface Failure {
  error?: {
    message?: string;
    status?: string;
    details?: {
      errors?: {
        message?: string;
        errorCode?: Record<string, string>;
        trigger?: Record<string, unknown>;
        location?: { fieldPathElements?: { fieldName?: string; index?: number }[] };
      }[];
    }[];
  };
}

export class GoogleAds {
  private readonly manager: string | undefined;
  /** The only ad accounts this can use, or empty for all of them. */
  private readonly allowed: string[];

  constructor(private readonly env: Env) {
    this.manager = env.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replace(/-/g, '');
    this.allowed = env.CUSTOMER_IDS.split(',')
      .map((id) => id.replace(/[-\s]/g, ''))
      .filter(Boolean);
    for (const name of [
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_REFRESH_TOKEN',
    ] as const) {
      if (!env[name]) throw new Error(`${name} isn't set. See docs/google-ads.md`);
    }
  }

  /** The IDs of the accounts that this sign-in can use directly. */
  async listCustomers(): Promise<string[]> {
    const { resourceNames = [] } = await this.request<{ resourceNames?: string[] }>(
      'customers:listAccessibleCustomers',
    );
    return resourceNames
      .map((name) => name.replace('customers/', ''))
      .filter((id) => this.isAllowed(id));
  }

  /** The accounts under the manager account, if there is one. */
  async listUnderManager(): Promise<Row[] | null> {
    if (!this.manager) return null;
    const rows = await this.readAll(
      this.manager,
      `SELECT customer_client.id, customer_client.descriptive_name,
         customer_client.currency_code, customer_client.manager, customer_client.status
       FROM customer_client`,
      1000,
    );
    return rows.filter((row) =>
      this.isAllowed(String((row.customerClient as { id?: unknown } | undefined)?.id)),
    );
  }

  /** Runs a GAQL query, which can only read. Stops once it has `limit` rows. */
  async search(customerId: string, query: string, limit: number): Promise<Row[]> {
    this.requireAllowed(customerId);
    return this.readAll(customerId, query, limit);
  }

  private async readAll(customerId: string, query: string, limit: number): Promise<Row[]> {
    const rows: Row[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.request<{ results?: Row[]; nextPageToken?: string }>(
        `customers/${customerId}/googleAds:search`,
        { query, ...(pageToken && { pageToken }) },
      );
      rows.push(...(page.results ?? []));
      pageToken = page.nextPageToken;
    } while (pageToken && rows.length < limit);
    return rows.slice(0, limit);
  }

  /** What people search for, from Google's keyword planner. */
  async keywordIdeas(customerId: string, question: Row): Promise<Row[]> {
    this.requireAllowed(customerId);
    const { results = [] } = await this.request<{ results?: Row[] }>(
      `customers/${customerId}:generateKeywordIdeas`,
      question,
    );
    return results;
  }

  /** Looks up which fields a GAQL query can use. */
  async searchFields(query: string): Promise<Row[]> {
    const { results = [] } = await this.request<{ results?: Row[] }>('googleAdsFields:search', {
      query,
    });
    return results;
  }

  /** Asks Google to check changes without making them. */
  async validate(customerId: string, operations: Operation[]): Promise<void> {
    this.requireAllowed(customerId);
    await this.request(`customers/${customerId}/googleAds:mutate`, {
      mutateOperations: operations,
      validateOnly: true,
    });
  }

  /**
   * Makes changes: all of them, or none. This isn't retried, because a request that
   * seemed to fail may have worked.
   */
  async mutate(customerId: string, operations: Operation[]): Promise<string[]> {
    this.requireAllowed(customerId);
    const { mutateOperationResponses: responses = [] } = await this.request<{
      mutateOperationResponses?: Record<string, { resourceName?: string }>[];
    }>(
      `customers/${customerId}/googleAds:mutate`,
      { mutateOperations: operations, validateOnly: false },
      1,
    );
    return responses.flatMap((response) =>
      Object.values(response).map((result) => result.resourceName ?? ''),
    );
  }

  private isAllowed(customerId: string): boolean {
    return !this.allowed.length || this.allowed.includes(customerId);
  }

  private requireAllowed(customerId: string): void {
    if (!this.isAllowed(customerId)) {
      throw new GoogleRefusal(
        `Ad account ${customerId} isn't one of ${this.env.BUSINESS}'s. Use list_ad_accounts`,
      );
    }
  }

  private async request<T>(path: string, body?: unknown, attempts?: number): Promise<T> {
    const response = await fetchWithRetry(
      `${API}/${path}`,
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          ...(this.manager && { 'login-customer-id': this.manager }),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      attempts,
    );
    if (response.ok) return response.json<T>();
    if (response.status === 401) await this.env.KV.delete(TOKEN_KEY);
    const message = describe(await response.json<Failure>().catch(() => ({})), response.status);
    // Only a 4xx says for sure that nothing happened.
    throw response.status < 500 ? new GoogleRefusal(message) : new Error(message);
  }

  /** Access tokens last an hour, so they're shared through KV. */
  private async accessToken(): Promise<string> {
    const cached = await this.env.KV.get(TOKEN_KEY);
    if (cached) return cached;
    const response = await fetchWithRetry('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.env.GOOGLE_CLIENT_ID ?? '',
        client_secret: this.env.GOOGLE_CLIENT_SECRET ?? '',
        refresh_token: this.env.GOOGLE_REFRESH_TOKEN ?? '',
      }),
    });
    const result = await response
      .json<{ access_token?: string; expires_in?: number; error?: string }>()
      .catch(() => null);
    if (!response.ok || !result?.access_token) {
      const reason = result?.error ?? `HTTP ${response.status}`;
      throw new GoogleRefusal(
        reason === 'invalid_grant'
          ? 'The Google sign-in has expired. Run the sign-in again. See docs/google-ads.md'
          : `Google refused the sign-in (${reason})`,
      );
    }
    // KV keeps things for at least a minute. Ends early, so it can't run out mid-use.
    const lasts = (result.expires_in ?? 0) - 300;
    if (lasts >= 60) {
      await this.env.KV.put(TOKEN_KEY, result.access_token, { expirationTtl: lasts });
    }
    return result.access_token;
  }
}

function describe({ error }: Failure, status: number): string {
  const errors = (error?.details ?? []).flatMap((detail) => detail.errors ?? []);
  if (!errors.length) return `Google Ads: ${error?.message ?? `HTTP ${status}`}`;
  const lines = errors.map(({ message, errorCode, trigger, location }) => {
    const place = (location?.fieldPathElements ?? [])
      .map(({ fieldName, index }) => fieldName + (index === undefined ? '' : `[${index}]`))
      .join('.');
    const parts = [
      message ?? 'Unknown error',
      `(${Object.values(errorCode ?? {}).join(', ') || status})`,
      place && `at ${place}`,
      trigger && `because of ${JSON.stringify(Object.values(trigger)[0])}`,
    ];
    return parts.filter(Boolean).join(' ');
  });
  return `Google Ads refused this:\n${lines.join('\n')}`;
}
