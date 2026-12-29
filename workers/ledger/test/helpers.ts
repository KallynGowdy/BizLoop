import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { findTransactions, type Transaction } from '../src/books.ts';
import worker from '../src/index.ts';
import { decimal } from '../src/values.ts';

export function context(email: string | null = 'owner@example.com'): ExecutionContext {
  const access = email && { aud: 'test', getIdentity: async () => ({ email }) };
  return { waitUntil() {}, passThroughOnException() {}, ...(access && { access }) } as never;
}

export function send(path: string, init: RequestInit = {}, ctx = context()): Promise<Response> {
  const request = new Request(`https://ledger.example.com${path}`, init);
  return worker.fetch(request as never, env, ctx) as Promise<Response>;
}

/** Calls a tool the way an MCP client does. Throws if it reports an error. */
export async function callTool(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const response = await send('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const body = await response.text();
  const message = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
  if (message.error) throw new Error(message.error.message);
  const [content] = message.result.content;
  if (message.result.isError) throw new Error(content.text);
  return content.text;
}

/** Every transaction, oldest first. */
export async function ledger(): Promise<Transaction[]> {
  return (await findTransactions(env.DB, {})).reverse();
}

export async function only(): Promise<Transaction> {
  const [first, ...rest] = await ledger();
  if (!first || rest.length) throw new Error(`Expected one transaction, not ${rest.length + 1}`);
  return first;
}

export function amounts(transaction: Transaction): string[] {
  return transaction.postings.map((p) => `${p.account} ${decimal(p.cents)}`);
}

export function mockFetch(answer: (url: URL, init: RequestInit) => unknown): void {
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const result = answer(new URL(String(input)), (init ?? {}) as RequestInit);
    return result instanceof Response ? result : Response.json(result);
  });
}
