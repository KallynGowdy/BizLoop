import {
  type CallToolResult,
  createMcpHandler,
  type McpServer,
} from '@modelcontextprotocol/server';

/** Marks a tool that changes nothing, so clients can run it without asking. */
export const READ_ONLY = { readOnlyHint: true } as const;

/** Answers an MCP request with a server built just for it. Nothing is kept between requests. */
export function serveMcp(request: Request, build: () => McpServer): Promise<Response> {
  return createMcpHandler(build).fetch(request);
}

export function text(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] };
}

export function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2));
}
