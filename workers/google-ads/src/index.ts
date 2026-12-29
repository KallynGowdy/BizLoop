import { authenticate, serveMcp } from '@bizloop/mcp-kit';
import type { Env } from './env.ts';
import { googleAdsServer } from './tools.ts';

export default {
  async fetch(request, env, ctx) {
    const person = await authenticate(request, ctx, 'marketing', env.ROLES);
    if (person instanceof Response) return person;
    if (new URL(request.url).pathname === '/mcp') {
      return serveMcp(request, () => googleAdsServer(env, person));
    }
    return new Response('Not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
