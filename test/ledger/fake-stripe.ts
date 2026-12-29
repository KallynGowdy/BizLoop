import { mockFetch } from '../helpers.ts';

export const PRO = 'prod_pro';
export const TEAM = 'prod_team';
export const ONCE = 'prod_once';

type Item = Record<string, unknown> & { id: string };

/** Noon in New York, unless another hour of UTC is given. */
export function at(date: string, hour = 17): number {
  return Date.parse(date) / 1000 + hour * 3600;
}

export function line(
  product: string,
  amount: number,
  { start = '2026-12-10', end = '2027-12-10', discount = 0, tax = 0, inclusive = false } = {},
) {
  return {
    amount,
    discount_amounts: [{ amount: discount }],
    period: { start: at(start), end: at(end) },
    pricing: { price_details: { product } },
    taxes: tax ? [{ amount: tax, tax_behavior: inclusive ? 'inclusive' : 'exclusive' }] : [],
  };
}

interface Options {
  fee?: number;
  date?: string;
  hour?: number;
  currency?: string;
  source?: string;
}

/** A made-up Stripe account. */
export class FakeStripe {
  pageSize = 100;
  balance: number | null = null;
  transactions: (Item & { created: number; net: number })[] = [];
  private objects = new Map<string, unknown>();
  private lists = new Map<string, Item[]>();
  private invoiceOf = new Map<string, string>();
  private sessionOf = new Map<string, string>();

  constructor() {
    mockFetch((url, init) => {
      if (init.method && init.method !== 'GET') throw new Error('It must never write to Stripe');
      if (url.origin !== 'https://api.stripe.com') throw new Error(`Unexpected ${url}`);
      return this.answer(url.pathname.replace('/v1/', ''), url.searchParams);
    });
  }

  add(category: string, amount: number, options: Options = {}): number {
    const { fee = 0, date = '2026-12-10', hour, currency = 'usd', source } = options;
    const number = this.transactions.length + 1;
    this.transactions.push({
      id: `txn_${number}`,
      amount,
      fee,
      net: amount - fee,
      currency,
      created: at(date, hour),
      reporting_category: category,
      source: source ?? `src_${number}`,
    });
    return number;
  }

  charge(amount: number, options: Options & { paidIn?: string } = {}): number {
    const number = this.transactions.length + 1;
    this.objects.set(`charges/ch_${number}`, {
      id: `ch_${number}`,
      currency: options.paidIn ?? 'usd',
      payment_intent: `pi_${number}`,
    });
    return this.add('charge', amount, { ...options, source: `ch_${number}` });
  }

  invoice(
    amount: number,
    lines: ReturnType<typeof line>[],
    options: Options & { paidIn?: string; before?: number; after?: number } = {},
  ): void {
    const number = this.charge(amount, options);
    this.invoiceOf.set(`pi_${number}`, `in_${number}`);
    this.objects.set(`invoices/in_${number}`, {
      starting_balance: options.before ?? 0,
      ending_balance: options.after ?? 0,
    });
    this.lists.set(
      `invoices/in_${number}/lines`,
      lines.map((item, index) => ({ ...item, id: `il_${index}` })),
    );
  }

  checkout(amount: number, product: string, tax = 0): void {
    const number = this.charge(amount);
    this.sessionOf.set(`pi_${number}`, `cs_${number}`);
    this.lists.set(`checkout/sessions/cs_${number}/line_items`, [
      { id: 'li_1', amount_total: amount, amount_tax: tax, price: { product } },
    ]);
  }

  private answer(path: string, query: URLSearchParams): unknown {
    const found = (id: string | undefined, key: string) =>
      this.page(id ? [{ id, [key]: id }] : [], query);
    if (path === 'balance_transactions') {
      const since = Number(query.get('created[gte]'));
      return this.page(this.transactions.filter((t) => t.created >= since).reverse(), query);
    }
    if (path === 'balance') {
      const total = this.balance ?? this.transactions.reduce((sum, t) => sum + t.net, 0);
      return {
        available: [{ amount: total - 100, currency: 'usd' }],
        pending: [
          { amount: 100, currency: 'usd' },
          { amount: 999, currency: 'eur' },
        ],
      };
    }
    if (path === 'invoice_payments') {
      return found(this.invoiceOf.get(query.get('payment[payment_intent]') ?? ''), 'invoice');
    }
    if (path === 'checkout/sessions') {
      return found(this.sessionOf.get(query.get('payment_intent') ?? ''), 'session');
    }
    const items = this.lists.get(path);
    if (items) return this.page(items, query);
    const object = this.objects.get(path);
    if (!object) throw new Error(`Unexpected request for ${path}`);
    return object;
  }

  private page(items: Item[], query: URLSearchParams) {
    const after = query.get('starting_after');
    const start = after ? items.findIndex((item) => item.id === after) + 1 : 0;
    const end = start + this.pageSize;
    return { data: items.slice(start, end), has_more: end < items.length };
  }
}
