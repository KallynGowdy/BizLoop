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

/** Sends a request the way an MCP client does. */
async function request(method: string, params: object, ctx: ExecutionContext) {
  const response = await send(
    '/mcp',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    },
    ctx,
  );
  const body = await response.text();
  if (!response.ok) throw new Error(body);
  const message = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

/** The names of the tools a person is offered. */
export async function listTools(email: string): Promise<string[]> {
  const { tools } = await request('tools/list', {}, context(email));
  return tools.map((tool: { name: string }) => tool.name);
}

/** Calls a tool, and throws if it reports an error. */
export async function callTool(
  name: string,
  args: Record<string, unknown> = {},
  email?: string,
): Promise<string> {
  const result = await request('tools/call', { name, arguments: args }, context(email));
  const [content] = result.content;
  if (result.isError) throw new Error(content.text);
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
