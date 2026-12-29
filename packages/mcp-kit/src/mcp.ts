import { type CallToolResult, createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { Person } from './access.ts';

/**
 * Marks a tool that changes nothing. Clients can run it without asking, and people who can
 * only read can use it. **Every tool without this is refused to them**, so a tool that
 * changes anything must never have it.
 */
export const READ_ONLY = { readOnlyHint: true } as const;

/**
 * A server that offers a person only the tools their role allows. It says which business it's
 * for, because someone can be connected to the same tool for several.
 */
export function mcpServer(
  tool: string,
  business: string,
  about: string,
  person: Person,
): McpServer {
  const instructions = `This is only for the business named ${JSON.stringify(business)}. Other \
businesses have their own copies of these tools. If it isn't clear which business the person means, \
ask before changing anything.\n\n${about}`;
  const reader = `\n\nThis person's role (${person.role}) can only read here. Tools that change \
things are turned off. If they ask for a change, say that someone with another role has to make it.`;
  const server = new McpServer(
    { name: `bizloop-${tool}`, title: `${business} ${tool}`, version: '1.0.0' },
    { instructions: person.canChange ? instructions : instructions + reader },
  );
  if (!person.canChange) {
    const register = server.registerTool.bind(server) as (
      ...args: unknown[]
    ) => ReturnType<McpServer['registerTool']>;
    server.registerTool = ((
      name: string,
      config: { annotations?: { readOnlyHint?: boolean } },
      run: unknown,
    ) => {
      const registered = register(name, config, run);
      // Leaves it out of the list, and refuses a call to it.
      if (config.annotations?.readOnlyHint !== true) registered.disable();
      return registered;
    }) as McpServer['registerTool'];
  }
  return server;
}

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
