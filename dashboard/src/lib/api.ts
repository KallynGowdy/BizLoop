/**
 * Talks to the Worker. The numbers come from the same tools that Claude uses, so the
 * person's role limits both in the same way.
 */
import { queryOptions } from '@tanstack/react-query';
import type { Me } from '../../../src/dashboard-types.ts';

export type {
  ConnectedApp,
  PersonWithRole,
  RoleChange,
  RoleHistory,
} from '../../../src/dashboard-types.ts';

/** Cloudflare Access wants the person to sign in again. */
export class SignedOut extends Error {
  constructor() {
    super('You have been signed out. Reload the page to sign in again.');
  }
}

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/app/api/${path}`, {
    // Access answers with a redirect to its own site, which a script can't follow.
    redirect: 'manual',
    ...(body !== undefined && {
      method: 'POST',
      // The browser sets the type of a form itself.
      ...(body instanceof FormData
        ? { body }
        : {
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json, text/event-stream',
            },
            body: JSON.stringify(body),
          }),
    }),
  });
  if (response.type === 'opaqueredirect' || response.status === 401) throw new SignedOut();
  const text = await response.text();
  if (!response.ok) throw new Error(text || `The server answered ${response.status}`);
  return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text) as T;
}

interface Answer {
  error?: { message: string };
  result?: { isError?: boolean; content: { text: string }[] };
}

/** What a tool said when it refused or failed. Any other error means its answer never arrived. */
export class ToolError extends Error {}

/** Uses one of the business's tools. */
export async function callTool(name: string, args: object = {}): Promise<string> {
  const { error, result } = await api<Answer>('mcp', {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const text = result?.content[0]?.text ?? '';
  if (error || result?.isError) throw new ToolError(error?.message ?? text);
  return text;
}

/** Something a tool reads. Everything under `['tool']` is read again after a change. */
export function toolQuery<T>(name: string, args: object = {}) {
  return queryOptions({
    queryKey: ['tool', name, args],
    queryFn: async () => JSON.parse(await callTool(name, args)) as T,
  });
}

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: () => api<Me>('me'),
  staleTime: Number.POSITIVE_INFINITY,
});

export interface LedgerStatus {
  transactions: { total: number; to_review: number; uncategorized: number };
  attention: { id: number; message: string }[];
  balances: { account: string; matches: boolean | null; difference: string | null }[];
  last_import: {
    finished_at: string;
    results: { source: string; error?: string | null }[];
  } | null;
}

export interface Account {
  name: string;
  tax_category: string | null;
  closed_on: string | null;
  balance: string;
}

export interface Summary {
  total: { amount: string; transactions: number; to_review: number };
  groups: { account?: string; month?: string; amount: string }[];
}

export interface Transaction {
  id: string;
  date: string;
  payee: string;
  description: string;
  needs_review: boolean;
  review: string | null;
  postings: { account: string; amount: string }[];
}
