import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/**
 * Puts the finished dashboard in one JSON file, which becomes part of the Worker.
 *
 * Cloudflare's static assets would be the usual way, but a Worker that has them isn't told
 * who Cloudflare Access signed in (`ctx.access`), and everything under `/app` depends on that.
 */
function oneFile(): Plugin {
  return {
    name: 'one-file',
    apply: 'build',
    // After Vite adds index.html.
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files: Record<string, string> = {};
      for (const [name, file] of Object.entries(bundle)) {
        const content = file.type === 'chunk' ? file.code : file.source;
        if (typeof content !== 'string' || !/\.(html|js|css)$/.test(name)) {
          throw new Error(`src/dashboard.ts can't serve ${name}`);
        }
        files[name] = content;
        delete bundle[name];
      }
      if (!files['index.html']) throw new Error('index.html is missing');
      const folder = path.join(import.meta.dirname, '..', 'dist');
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'dashboard.json'), JSON.stringify(files));
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  base: '/app/',
  plugins: [react(), tailwindcss(), oneFile()],
  resolve: { alias: { '@': path.join(import.meta.dirname, 'src') } },
  build: { outDir: '../dist', emptyOutDir: true, chunkSizeWarningLimit: 1500 },
  // For `npm run dev:dashboard`, next to `npm run dev`.
  server: {
    // The address stays as it is, because the Worker refuses requests from other sites.
    proxy: Object.fromEntries(
      ['/app/api', '/app/import', '/app/ledger.beancount'].map((route) => [
        route,
        { target: 'http://localhost:8787', changeOrigin: false },
      ]),
    ),
  },
});
