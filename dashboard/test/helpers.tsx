import { createMemoryHistory } from '@tanstack/react-router';
import { cleanup, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, vi } from 'vitest';
import type { Account, PersonWithRole, RoleHistory, Transaction } from '@/lib/api';
import type { Me } from '../../src/dashboard-types.ts';
import { createApp } from '../src/app.tsx';

afterEach(cleanup);

type Args = Record<string, unknown>;
type Tool = (args: Args) => unknown;

const ACCESS: Record<string, Me['access']> = {
  owner: { ledger: 'write', 'google-ads': 'write' },
  accountant: { ledger: 'write', 'google-ads': 'read' },
  marketing: { ledger: 'read', 'google-ads': 'write' },
  'read-only': { ledger: 'read', 'google-ads': 'read' },
};

export const accounts: Account[] = [
  'Assets:Bank:Checking',
  'Assets:Stripe',
  'Liabilities:CreditCard',
  'Income:Sales',
  'Income:Uncategorized',
  'Expenses:Hosting',
  'Expenses:StripeFees',
  'Expenses:Uncategorized',
].map((name) => ({ name, tax_category: null, closed_on: null, balance: '0.00' }));

/** A bank transaction, unless it's given other postings. */
export function transaction(id: string, payee: string, given: Partial<Transaction> = {}) {
  return {
    id,
    payee,
    date: '2026-12-10',
    description: '',
    needs_review: true,
    review: null,
    postings: [
      { account: 'Assets:Bank:Checking', amount: '-5.00' },
      { account: 'Expenses:Uncategorized', amount: '5.00' },
    ],
    ...given,
  } satisfies Transaction;
}

/** A made-up Worker. It records what it was asked, and a tool without an answer fails. */
export class FakeWorker {
  calls: { name: string; args: Args }[] = [];
  uploads: FormData[] = [];
  people: PersonWithRole[] = [];
  /** Answers `/app/api/people/history`, given its `before`. */
  answerHistory: (before: string | null) => RoleHistory = () => ({ changes: [], more: false });
  /** What was asked of `/app/api/people`, and why it's refused, if it is. */
  changes: [string, unknown][] = [];
  refusal: string | undefined;
  /** What `/app/api/import` answers. */
  answerImport: (form: FormData) => Response = () => Response.json({});
  tools: Record<string, Tool> = {
    list_accounts: () => accounts,
    list_transactions: () => ({ transactions: [], more: false }),
    summarize: () => ({
      total: { amount: '0.00', transactions: 0, to_review: 0 },
      groups: [],
    }),
    ledger_status: () => ({
      transactions: { total: 0, to_review: 0, uncategorized: 0 },
      attention: [],
      balances: [],
      last_import: null,
    }),
    list_ad_accounts: () => ({ direct: [] }),
    list_marketing_goals: () => [],
    list_ad_drafts: () => [],
  };

  constructor(role = 'owner', access = ACCESS[role]) {
    const me = {
      business: 'Test business',
      email: 'someone@example.com',
      role,
      access,
      today: '2026-12-29',
      mcp_url: 'https://bizloop.example.com/mcp',
    };
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const [path, query] = String(url).split('?');
      switch (path) {
        case '/app/api/people/history':
          return Response.json(this.answerHistory(new URLSearchParams(query).get('before')));
        case '/app/api/me':
          return Response.json(me);
        case '/app/api/apps':
          return Response.json([]);
        case '/app/api/people':
          return Response.json(this.people);
        case '/app/api/people/add':
        case '/app/api/people/change':
        case '/app/api/people/remove':
          this.changes.push([
            String(url).slice('/app/api/'.length),
            JSON.parse(String(init?.body)),
          ]);
          return this.refusal ? new Response(this.refusal, { status: 409 }) : Response.json({});
        case '/app/api/import': {
          const form = init?.body as unknown as FormData;
          this.uploads.push(form);
          return this.answerImport(form);
        }
        case '/app/api/mcp':
          return this.answerTool(JSON.parse(String(init?.body)).params);
      }
      throw new Error(`Nothing answers ${url}`);
    });
  }

  used(name: string): Args[] {
    return this.calls.filter((call) => call.name === name).map((call) => call.args);
  }

  private answerTool({ name, arguments: args }: { name: string; arguments: Args }): Response {
    this.calls.push({ name, args });
    const tool = this.tools[name];
    if (!tool) throw new Error(`Nothing answers ${name}`);
    let result: object;
    try {
      const answer = tool(args);
      if (answer instanceof Response) return answer;
      const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
      result = { content: [{ text }] };
    } catch (error) {
      result = { isError: true, content: [{ text: (error as Error).message }] };
    }
    // The Worker answers tools as a stream with one event.
    return new Response(`event: message\ndata: ${JSON.stringify({ result })}\n\n`);
  }
}

/** Opens the dashboard at an address, such as `/transactions`. */
export function open(address: string) {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  render(createApp(createMemoryHistory({ initialEntries: [`/app${address}`] })));
  return userEvent.setup();
}
