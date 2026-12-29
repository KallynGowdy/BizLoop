import { mockFetch } from '../helpers.ts';

export const PRO = 'prod_pro';
export const TEAM = 'prod_team';
export const ONCE = 'prod_once';

interface Credit {
  balance_transfer?: { type: string };
  bank_transfer?: object;
}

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
  /** Its accounts in Stripe Treasury, and what each holds. */
  accounts = new Map<string, { name: string | null; status: string; out: number }>();
  /** Set this to be refused, like a key without that permission. */
  treasuryError: number | null = null;
  moves: (Item & { created: string; financial_account: string; status: string; cents: number })[] =
    [];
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

  account(id: string, name: string | null = null): void {
    this.accounts.set(id, { name, status: 'open', out: 0 });
  }

  /** Money going in or out of an account in Stripe Treasury. */
  move(
    account: string,
    category: string,
    cents: number,
    options: {
      date?: string;
      posted?: string;
      status?: string;
      currency?: string;
      from?: string;
      text?: string;
      credit?: Credit;
    } = {},
  ) {
    const { date = '2026-12-10', status = 'posted', currency = 'usd', credit } = options;
    const number = this.moves.length + 1;
    if (credit) this.objects.set(`/v2/money_management/received_credits/rc_${number}`, credit);
    const move = {
      id: `trxn_${number}`,
      financial_account: account,
      category,
      cents,
      status,
      balance_impact: { available: { value: cents, currency } },
      counterparty: options.from ? { name: options.from } : null,
      created: `${date}T17:00:00.000Z`,
      description: options.text ?? null,
      flow: credit ? { received_credit: `rc_${number}` } : {},
      status_transitions: { posted_at: `${options.posted ?? date}T17:00:00.000Z` },
    };
    this.moves.push(move);
    return move;
  }

  private treasury(path: string, query: URLSearchParams): unknown {
    if (this.treasuryError) {
      const error = { message: 'The key needs another permission' };
      return Response.json({ error }, { status: this.treasuryError });
    }
    const usd = (value: number) => ({ usd: { value, currency: 'usd' } });
    const show = (id: string) => {
      const account = this.accounts.get(id);
      if (!account) throw new Error(`There is no ${id}`);
      const { name, status, out } = account;
      const posted = this.moves.filter((m) => m.financial_account === id && m.status === 'posted');
      const total = posted.reduce((sum, m) => sum + m.cents, 0);
      return {
        id,
        display_name: name,
        status,
        balance: {
          available: usd(total - out),
          inbound_pending: usd(0),
          outbound_pending: usd(out),
        },
      };
    };
    const [kind, id] = path.split('/');
    if (kind === 'financial_accounts' && id) return show(id);
    if (kind === 'financial_accounts') {
      return { data: [...this.accounts.keys()].map(show), next_page_url: null };
    }
    if (kind !== 'transactions') return this.objects.get(`/v2/money_management/${path}`);
    const found = this.moves
      .filter(
        (m) =>
          m.financial_account === query.get('financial_account') &&
          Date.parse(m.created) >= Date.parse(query.get('created[gte]') ?? ''),
      )
      .reverse();
    const start = Number(query.get('page') ?? 0);
    const end = start + Math.min(this.pageSize, Number(query.get('limit')));
    query.set('page', String(end));
    return {
      data: found.slice(start, end),
      next_page_url: end < found.length ? `/v2/money_management/transactions?${query}` : null,
    };
  }

  private answer(path: string, query: URLSearchParams): unknown {
    if (path.startsWith('/v2/money_management/')) {
      return this.treasury(path.replace('/v2/money_management/', ''), query);
    }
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
