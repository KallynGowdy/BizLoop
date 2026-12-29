import { authenticate, serveMcp } from '@bizloop/mcp-kit';
import type { Env } from './env.ts';
import { googleAdsServer } from './tools.ts';

export default {
  async fetch(request, env, ctx) {
    const who = await authenticate(request, ctx);
    if (who instanceof Response) return who;
    if (new URL(request.url).pathname === '/mcp') {
      return serveMcp(request, () => googleAdsServer(env, who));
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
