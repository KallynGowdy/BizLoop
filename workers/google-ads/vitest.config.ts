import path from 'node:path';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        // These replace anything in .dev.vars, so tests never see a real key.
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(path.join(import.meta.dirname, 'migrations')),
          ROLES: JSON.stringify({
            'owner@example.com': 'owner',
            'accountant@example.com': 'accountant',
            'marketing@example.com': 'marketing',
            'reader@example.com': 'read-only',
          }),
          GOOGLE_ADS_DEVELOPER_TOKEN: 'test-developer-token',
          GOOGLE_CLIENT_ID: 'test-client',
          GOOGLE_CLIENT_SECRET: 'test-secret',
          GOOGLE_REFRESH_TOKEN: 'test-refresh',
          GOOGLE_ADS_LOGIN_CUSTOMER_ID: '',
          MAX_DAILY_BUDGET: '100',
        },
      },
    })),
  ],
  test: { setupFiles: ['./test/setup.ts'] },
});
