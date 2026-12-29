import { authenticate, serveMcp } from '@bizloop/mcp-kit';
import { exportBeancount } from './beancount.ts';
import type { Env } from './env.ts';
import { backUp, runImport } from './import.ts';
import { ledgerServer } from './tools.ts';
import { upload, uploadPage } from './upload.ts';

export default {
  async fetch(request, env, ctx) {
    const who = await authenticate(request, ctx);
    if (who instanceof Response) return who;
    const url = new URL(request.url);
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /import':
        return uploadPage(env);
      case 'POST /import':
        return upload(request, env, who);
      case 'GET /ledger.beancount':
        return new Response(await exportBeancount(env), {
          headers: { 'Content-Disposition': 'attachment; filename="ledger.beancount"' },
        });
    }
    if (url.pathname === '/mcp') return serveMcp(request, () => ledgerServer(env, who, url.origin));
    return new Response('Not found', { status: 404 });
  },

  async scheduled(_event, env) {
    const results = await runImport(env);
    await backUp(env);
    // Marks the run as failed in Cloudflare. Its log has only names, never amounts; the
    // reasons are in ledger_status.
    const failed = results.filter((result) => result.error).map((result) => result.source);
    if (failed.length) throw new Error(`Couldn't import from ${failed.join(', ')}`);
  },
} satisfies ExportedHandler<Env>;
