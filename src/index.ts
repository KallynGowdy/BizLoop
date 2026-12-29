import { refuse, signedIn } from './access.ts';
import { authorize, serveApps } from './connect.ts';
import { dashboardApi, serveDashboard } from './dashboard.ts';
import type { Env } from './env.ts';
import { exportBeancount } from './ledger/beancount.ts';
import { backUp, runImport } from './ledger/import.ts';
import { upload, uploadPage } from './ledger/upload.ts';

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    // Cloudflare Access protects `/app`. Everything else needs a token that was made there.
    if (pathname !== '/app' && !pathname.startsWith('/app/')) return serveApps(request, env, ctx);

    const person = await signedIn(request, env, ctx);
    if (person instanceof Response) return person;
    const { ledger } = person.access;
    switch (`${request.method} ${pathname}`) {
      case 'GET /app/authorize':
      case 'POST /app/authorize':
        return authorize(request, env, person);
      case 'GET /app/import':
      case 'POST /app/import':
        if (ledger !== 'write') return refuse(`Your role (${person.role}) can't change the ledger`);
        return request.method === 'GET' ? uploadPage(env) : upload(request, env, person.email);
      case 'GET /app/ledger.beancount':
        if (ledger === 'none') return refuse("This business doesn't use the ledger");
        return new Response(await exportBeancount(env), {
          headers: { 'Content-Disposition': 'attachment; filename="ledger.beancount"' },
        });
    }
    if (pathname.startsWith('/app/api/')) return dashboardApi(request, env, person);
    if (request.method === 'GET') return serveDashboard(pathname);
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
