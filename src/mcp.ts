import { type CallToolResult, createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import type { Env } from './env.ts';
import { googleAdsTools } from './google-ads/tools.ts';
import { ledgerTools } from './ledger/tools.ts';
import { type Access, AREAS, type Area, type Person } from './roles.ts';

/**
 * Marks a tool that changes nothing. Apps can run it without asking, and it's all that
 * people and apps with read access can use. **Every tool without this is refused to them**,
 * so a tool that changes anything must never have it.
 */
export const READ_ONLY = { readOnlyHint: true } as const;

export type Tools = Pick<McpServer, 'registerTool'>;

const TOOLS: Record<
  Area,
  { about: string; add: (tools: Tools, env: Env, who: string, origin: string) => void }
> = { ledger: ledgerTools, 'google-ads': googleAdsTools };

/**
 * Answers an MCP request with a server built just for it, with only the tools that `access`
 * allows. Nothing is kept between requests.
 */
export function serveMcp(
  request: Request,
  env: Env,
  person: Person,
  access: Access,
): Promise<Response> {
  return createMcpHandler(() => {
    const server = new McpServer(
      { name: 'bizloop', title: `${env.BUSINESS} (BizLoop)`, version: '1.0.0' },
      { instructions: describe(env, person, access) },
    );
    for (const area of Object.keys(TOOLS) as Area[]) {
      const register = server.registerTool.bind(server) as (
        ...args: unknown[]
      ) => ReturnType<McpServer['registerTool']>;
      const registerTool = (
        name: string,
        config: { annotations?: { readOnlyHint?: boolean } },
        run: unknown,
      ) => {
        const tool = register(name, config, run);
        const reads = config.annotations?.readOnlyHint === true;
        // Leaves it out of the list, and refuses a call to it.
        if (access[area] !== 'write' && !(access[area] === 'read' && reads)) tool.disable();
        return tool;
      };
      TOOLS[area].add(
        { registerTool: registerTool as McpServer['registerTool'] },
        env,
        person.email,
        new URL(request.url).origin,
      );
    }
    return server;
  }).fetch(request);
}

function describe(env: Env, person: Person, access: Access): string {
  const parts = [
    `This is only for the business named ${JSON.stringify(env.BUSINESS)}. Other businesses have \
their own connections. If it isn't clear which business the person means, ask before changing \
anything.`,
  ];
  for (const area of Object.keys(AREAS) as Area[]) {
    // The business doesn't use it.
    if (person.access[area] === 'none') continue;
    const about = access[area] === 'none' ? '' : `\n\n${TOOLS[area].about}`;
    parts.push(`# ${AREAS[area]}\n\n${limits(area, person, access)}${about}`);
  }
  return parts.join('\n\n');
}

/** Says why something isn't possible, so the person can be told what would help. */
function limits(area: Area, person: Person, access: Access): string {
  if (access[area] === 'write') return 'You can read and change this.';
  const able = access[area] === 'read' ? 'You can only read this' : "You can't use this";
  return access[area] === person.access[area]
    ? `${able}, because of the person's role (${person.role}). An owner can change that in the dashboard.`
    : `${able}, because that's what the person chose when they connected this app. They can \
connect it again to choose differently.`;
}

export function text(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] };
}

export function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2));
}
