import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { findPerson } from '../src/access.ts';
import type { Env } from '../src/env.ts';
import worker from '../src/index.ts';
import { findTransactions, type Transaction } from '../src/ledger/books.ts';
import { decimal } from '../src/ledger/values.ts';
import { serveMcp } from '../src/mcp.ts';
import { limitTo, SCOPES } from '../src/roles.ts';

export const ORIGIN = 'https://bizloop.example.com';

export function context(email: string | null = 'owner@example.com'): ExecutionContext {
  const access = email && { aud: 'test', getIdentity: async () => ({ email }) };
  return { waitUntil() {}, passThroughOnException() {}, ...(access && { access }) } as never;
}

export function send(
  path: string,
  init: RequestInit = {},
  ctx = context(),
  settings: Partial<Env> = {},
): Promise<Response> {
  const request = new Request(`${ORIGIN}${path}`, { redirect: 'manual', ...init });
  return worker.fetch(request as never, { ...env, ...settings }, ctx) as Promise<Response>;
}

/** Asks for something the way the dashboard does. */
export function post(path: string, body: object, email = 'owner@example.com'): Promise<Response> {
  const init = { method: 'POST', headers: { Origin: ORIGIN }, body: JSON.stringify(body) };
  return send(`/app/api/${path}`, init, context(email));
}

export function mcpRequest(method: string, params: object): RequestInit {
  return {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-06-18',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: each method has its own result
export async function mcpResult(response: Response): Promise<any> {
  const body = await response.text();
  if (!response.ok) throw new Error(body);
  const message = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

interface As {
  email?: string;
  scopes?: string[];
}

/** Skips connecting an app, which connect.test.ts covers. */
export async function ask(
  method: string,
  params: object,
  { email = 'owner@example.com', scopes = SCOPES }: As = {},
  settings: Partial<Env> = {},
) {
  const used = { ...env, ...settings };
  const person = await findPerson(used, email);
  if (typeof person === 'string') throw new Error(person);
  const request = new Request(`${ORIGIN}/mcp`, mcpRequest(method, params));
  return mcpResult(await serveMcp(request, used, person, limitTo(person.access, scopes)));
}

/** The names of the tools an app is offered. */
export async function listTools(as: As, settings: Partial<Env> = {}): Promise<string[]> {
  const { tools } = await ask('tools/list', {}, as, settings);
  return tools.map((tool: { name: string }) => tool.name).sort();
}

/** Calls a tool, and throws if it reports an error. */
export async function callTool(
  name: string,
  args: Record<string, unknown> = {},
  as: As = {},
): Promise<string> {
  const result = await ask('tools/call', { name, arguments: args }, as);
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
