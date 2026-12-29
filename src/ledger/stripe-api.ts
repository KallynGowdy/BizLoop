/** Reads from Stripe. Nothing here can change anything there. */

import { fetchWithRetry } from '../http.ts';

// The objects between a charge and its invoice change between API versions, so check
// `findPurchase` in stripe.ts against Stripe's docs before changing this.
const API_VERSION = '2026-12-16.endive';
const ORIGIN = 'https://api.stripe.com';

type Parameters = Record<string, string | number>;
export type Get = <T>(path: string, parameters?: Parameters) => Promise<T>;

export class StripeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Reads paths like `balance`, or like `/v2/money_management/transactions`. */
export function stripeClient(key: string): Get {
  return async (path, parameters = {}) => {
    const url = new URL(path, `${ORIGIN}/v1/`);
    // Stripe gives the address of the next page. The key must never go anywhere else.
    if (url.origin !== ORIGIN) throw new Error('Stripe gave an address that is not its own');
    for (const [name, value] of Object.entries(parameters)) {
      url.searchParams.set(name, String(value));
    }
    const response = await fetchWithRetry(url.href, {
      headers: { Authorization: `Bearer ${key}`, 'Stripe-Version': API_VERSION },
    });
    const body = await response.json<{ error?: { code?: string; message?: string } }>();
    if (!response.ok) {
      const reason = body.error?.message ?? body.error?.code ?? response.status;
      const what = url.pathname.replace(/^\/v\d\/(money_management\/)?/, '').split('/')[0];
      throw new StripeError(response.status, `Stripe refused to read ${what}: ${reason}`);
    }
    return body as never;
  };
}

/** Every item of a list in version 2 of the API, which has its own kind of pages. */
export async function listV2<T>(get: Get, path: string, parameters: Parameters): Promise<T[]> {
  type Page = { data: T[]; next_page_url?: string | null };
  let page = await get<Page>(path, parameters);
  const items = [...page.data];
  while (page.next_page_url) {
    page = await get<Page>(page.next_page_url);
    items.push(...page.data);
  }
  return items;
}
