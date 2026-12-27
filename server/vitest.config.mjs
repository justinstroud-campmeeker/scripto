import { defineConfig } from 'vitest/config';
import { cloudflareTest } from '@cloudflare/vitest-plugin';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        bindings: {
          ADMIN_KEY: 'test-admin-key-0123456789',
          SESSION_SECRET: 'test-session-secret-0123456789abcdef',
          PBKDF2_ITERATIONS: '1000',
        },
      },
    }),
  ],
});
